import { and, asc, eq } from 'drizzle-orm'
import { config } from '../config.js'
import { db } from '../db/connection.js'
import { splitContractPayments, splitContractRecipients, splitContracts } from '../db/schema.js'
import { ensureCustomer, getStripe } from '../integrations/stripe.js'
import { addCredit, creditBalance, takeCredit } from '../studio/credit.js'
import { contractsChainClient } from './chain-client.js'
import { SPLIT_CHAIN_META, type SplitChain } from './chains.js'
import { ContractsError, buildSplitV2Params } from './validation.js'

/**
 * Split contract deployment checkout & on-chain execution (LIV-164).
 *
 * Pricing: server-configured setup + gas fee (`CONTRACT_SPLIT_PRICE_CENTS`, default $9.00 on Polygon/Base),
 * free on Base Sepolia testnet (admin-only). Zero Virvi cut on split receipts (`distributionIncentive = 0`).
 *
 * Modeled directly on beats/payments.ts: supports Virvi Credit, Stripe Card Checkout, and free testnet deploys.
 */

const CHECKOUT_TTL_MS = 31 * 60_000
const appUrl = (path: string) => `${config.webAppUrl.replace(/\/+$/, '')}${path}`

export type SplitPayMethod = 'card' | 'credit'

export interface SplitDeployQuote {
  chain: SplitChain
  amountCents: number
  isTestnet: boolean
  virviFeePercent: 0
  lines: Array<{ label: string; cents: number }>
}

export function splitDeployQuote(chain: SplitChain): SplitDeployQuote {
  const meta = SPLIT_CHAIN_META[chain]
  if (meta.testnet) {
    return {
      chain,
      amountCents: 0,
      isTestnet: true,
      virviFeePercent: 0,
      lines: [{ label: `${meta.label} deploy (free testnet)`, cents: 0 }],
    }
  }
  const cents = config.contracts.splitPriceCents
  return {
    chain,
    amountCents: cents,
    isTestnet: false,
    virviFeePercent: 0,
    lines: [{ label: `Immutable 0xSplits v2.2 deploy on ${meta.label} (setup + gas)`, cents }],
  }
}

export interface SplitCheckoutPayer {
  id: string
  email: string | null
  admin: boolean
}

export type SplitCheckoutResult =
  | { kind: 'stripe_redirect'; url: string; paymentId: string }
  | { kind: 'deployed'; contractAddress: string; txHash: string; blockNumber: number; paymentId: string }

/**
 * Executes the on-chain 0xSplits v2.2 PushSplitFactoryV2.2 deployment for a paid/test contract row.
 * Uses `createSplitDeterministic` with the row's saved 32-byte salt, so retries are idempotent and never
 * deploy duplicate splits.
 */
export async function executeSplitDeployment(contractId: string, now = new Date()) {
  const [contract] = await db
    .select()
    .from(splitContracts)
    .where(eq(splitContracts.id, contractId))
    .limit(1)

  if (!contract) {
    throw new ContractsError(404, 'contract_not_found', 'Split contract not found.')
  }
  if (contract.status === 'deployed' && contract.contractAddress && contract.deployTxHash) {
    return {
      contractAddress: contract.contractAddress,
      txHash: contract.deployTxHash,
      blockNumber: contract.deployBlockNumber ?? 0,
      splitHash: contract.splitHash ?? '',
    }
  }

  const recipients = await db
    .select()
    .from(splitContractRecipients)
    .where(eq(splitContractRecipients.contractId, contract.id))
    .orderBy(asc(splitContractRecipients.position))

  if (recipients.length < 2) {
    throw new ContractsError(400, 'invalid_recipients', 'Split contract is missing valid recipients.')
  }

  await db
    .update(splitContracts)
    .set({ status: 'deploying', deployError: null, updatedAt: now })
    .where(eq(splitContracts.id, contract.id))

  const splitParams = buildSplitV2Params(recipients, contract.distributionIncentive)
  try {
    const deployed = await contractsChainClient().deployImmutablePushSplit(
      contract.chain,
      splitParams,
      contract.salt,
    )
    const doneAt = new Date()
    await db
      .update(splitContracts)
      .set({
        status: 'deployed',
        contractAddress: deployed.contractAddress,
        splitHash: deployed.splitHash,
        deployTxHash: deployed.txHash,
        deployBlockNumber: deployed.blockNumber,
        deployError: null,
        deployedAt: doneAt,
        updatedAt: doneAt,
      })
      .where(eq(splitContracts.id, contract.id))
    return deployed
  } catch (err) {
    const message = err instanceof Error ? err.message : 'On-chain deployment failed'
    await db
      .update(splitContracts)
      .set({
        status: 'failed',
        deployError: message.slice(0, 500),
        updatedAt: new Date(),
      })
      .where(eq(splitContracts.id, contract.id))
    throw err
  }
}

/**
 * Pays for and deploys a draft split contract via Virvi Credit, Stripe Card Checkout, or free Base Sepolia testnet.
 */
export async function checkoutAndDeploySplit(
  contractId: string,
  payer: SplitCheckoutPayer,
  method: SplitPayMethod,
  now = new Date(),
): Promise<SplitCheckoutResult> {
  const [contract] = await db
    .select()
    .from(splitContracts)
    .where(and(eq(splitContracts.id, contractId), eq(splitContracts.ownerId, payer.id)))
    .limit(1)

  if (!contract) {
    throw new ContractsError(404, 'contract_not_found', 'Split contract not found.')
  }
  if (contract.status === 'deployed') {
    throw new ContractsError(409, 'already_deployed', 'This split contract is already deployed on-chain.')
  }
  if (contract.status === 'deploying') {
    throw new ContractsError(409, 'deploy_in_progress', 'This split contract is currently deploying on-chain.')
  }

  const quote = splitDeployQuote(contract.chain)
  if (quote.isTestnet && !payer.admin) {
    throw new ContractsError(403, 'admin_only_testnet', 'Testnet split deployments are restricted to Virvi admins.')
  }
  if (!contractsChainClient().isDeployerConfigured()) {
    throw new ContractsError(
      503,
      'deployer_not_configured',
      'On-chain deployment wallet is not configured on this server yet.',
    )
  }

  const effectiveMethod: 'card' | 'credit' | 'test' = quote.isTestnet
    ? 'test'
    : quote.amountCents === 0
      ? 'credit'
      : method

  // 1. Free testnet or Virvi Credit path: atomic debit -> deploy -> auto-refund on failure
  if (effectiveMethod !== 'card') {
    if (effectiveMethod === 'credit' && quote.amountCents > 0) {
      const bal = await creditBalance(payer.id)
      if (bal < quote.amountCents) {
        throw new ContractsError(
          402,
          'insufficient_credit',
          `Your Virvi credit balance ($${(bal / 100).toFixed(2)}) doesn't cover the $${(quote.amountCents / 100).toFixed(2)} deployment fee. Pay by card instead.`,
        )
      }
    }

    const payment = await db.transaction(async (tx) => {
      const [pay] = await tx
        .insert(splitContractPayments)
        .values({
          contractId: contract.id,
          userId: payer.id,
          method: effectiveMethod,
          amountCents: quote.amountCents,
          status: 'paid',
          paidAt: now,
          createdAt: now,
        })
        .returning()

      if (effectiveMethod === 'credit' && quote.amountCents > 0) {
        const taken = await takeCredit(tx, payer.id, quote.amountCents, 'contract_split', pay.id, now)
        if (taken < quote.amountCents) {
          throw new ContractsError(402, 'insufficient_credit', 'Insufficient Virvi credit balance.')
        }
      }
      return pay
    })

    try {
      const deployed = await executeSplitDeployment(contract.id, now)
      return {
        kind: 'deployed',
        contractAddress: deployed.contractAddress,
        txHash: deployed.txHash,
        blockNumber: deployed.blockNumber,
        paymentId: payment.id,
      }
    } catch (err) {
      // Automatically refund Virvi credit if immediate deploy failed
      if (effectiveMethod === 'credit' && quote.amountCents > 0) {
        const refundAt = new Date()
        await db.transaction(async (tx) => {
          await addCredit(tx, payer.id, quote.amountCents, 'refund', payment.id, refundAt)
          await tx
            .update(splitContractPayments)
            .set({ status: 'refunded', refundedAt: refundAt })
            .where(eq(splitContractPayments.id, payment.id))
        })
      }
      throw err
    }
  }

  // 2. Stripe Card Checkout path
  if (!config.billingEnabled || !config.stripeSecretKey) {
    throw new ContractsError(503, 'billing_unavailable', 'Card payments are not enabled on this server. Pay with Virvi credit instead.')
  }

  const [pay] = await db
    .insert(splitContractPayments)
    .values({
      contractId: contract.id,
      userId: payer.id,
      method: 'card',
      amountCents: quote.amountCents,
      status: 'pending',
      createdAt: now,
    })
    .returning()

  let session: { id: string; url: string | null }
  try {
    const customer = await ensureCustomer(payer.id, payer.email)
    const metadata = {
      kind: 'contract_split',
      paymentId: pay.id,
      contractId: contract.id,
    }
    const expiresAt = Math.floor((now.getTime() + CHECKOUT_TTL_MS) / 1000)
    session = await (await getStripe()).checkout.sessions.create({
      mode: 'payment',
      customer,
      line_items: quote.lines
        .filter((l) => l.cents > 0)
        .map((l) => ({
          quantity: 1,
          price_data: {
            currency: 'usd',
            unit_amount: l.cents,
            product_data: { name: `Virvi Split Contract: ${contract.name}` },
          },
        })),
      metadata,
      payment_intent_data: { metadata },
      success_url: appUrl(`/contracts/?id=${contract.id}&payment=${pay.id}`),
      cancel_url: appUrl(`/contracts/?id=${contract.id}&payment=cancelled`),
      expires_at: expiresAt,
    })
  } catch (err) {
    console.error('[contracts] checkout session failed:', err instanceof Error ? err.message : err)
    await db.delete(splitContractPayments).where(eq(splitContractPayments.id, pay.id))
    throw new ContractsError(502, 'stripe_error', 'Could not start card checkout. Please try again.')
  }

  await db
    .update(splitContractPayments)
    .set({ stripeSessionId: session.id })
    .where(eq(splitContractPayments.id, pay.id))

  await db
    .update(splitContracts)
    .set({ status: 'payment_pending', updatedAt: now })
    .where(eq(splitContracts.id, contract.id))

  return {
    kind: 'stripe_redirect',
    url: session.url!,
    paymentId: pay.id,
  }
}

/**
 * Retries on-chain deployment for a contract whose payment is already marked `paid` (e.g. after a transient RPC outage).
 */
export async function retryPaidSplitDeployment(contractId: string, userId: string) {
  const [contract] = await db
    .select()
    .from(splitContracts)
    .where(and(eq(splitContracts.id, contractId), eq(splitContracts.ownerId, userId)))
    .limit(1)

  if (!contract) {
    throw new ContractsError(404, 'contract_not_found', 'Split contract not found.')
  }
  if (contract.status === 'deployed') {
    return {
      contractAddress: contract.contractAddress!,
      txHash: contract.deployTxHash!,
      blockNumber: contract.deployBlockNumber ?? 0,
      splitHash: contract.splitHash ?? '',
    }
  }

  const [paidRow] = await db
    .select()
    .from(splitContractPayments)
    .where(and(eq(splitContractPayments.contractId, contract.id), eq(splitContractPayments.status, 'paid')))
    .limit(1)

  if (!paidRow) {
    throw new ContractsError(402, 'payment_required', 'Complete deployment payment before retrying.')
  }

  return executeSplitDeployment(contract.id)
}

/**
 * Stripe webhook handler invoked from integrations/stripe.ts.
 * Returns true if the event belonged to a contract split checkout session (handled), false otherwise.
 */
export async function handleContractSplitSession(event: any): Promise<boolean> {
  if (event?.type !== 'checkout.session.completed' && event?.type !== 'checkout.session.expired') {
    return false
  }
  const session = event.data?.object
  if (!session || session.metadata?.kind !== 'contract_split') {
    return false
  }

  const paymentId = typeof session.metadata.paymentId === 'string' ? session.metadata.paymentId : null
  const contractId = typeof session.metadata.contractId === 'string' ? session.metadata.contractId : null
  if (!paymentId || !contractId) return true

  const now = new Date()
  if (event.type === 'checkout.session.expired') {
    await db
      .update(splitContractPayments)
      .set({ status: 'expired' })
      .where(and(eq(splitContractPayments.id, paymentId), eq(splitContractPayments.status, 'pending')))
    await db
      .update(splitContracts)
      .set({ status: 'draft', updatedAt: now })
      .where(and(eq(splitContracts.id, contractId), eq(splitContracts.status, 'payment_pending')))
    return true
  }

  if (session.payment_status !== 'paid') return true

  const paymentIntentId = typeof session.payment_intent === 'string' ? session.payment_intent : null
  const updated = await db
    .update(splitContractPayments)
    .set({ status: 'paid', stripePaymentIntentId: paymentIntentId, paidAt: now })
    .where(and(eq(splitContractPayments.id, paymentId), eq(splitContractPayments.status, 'pending')))
    .returning()

  if (updated.length === 0) {
    // Already granted (duplicate webhook delivery)
    return true
  }

  try {
    await executeSplitDeployment(contractId, now)
  } catch (err) {
    // Keep payment marked paid so owner can retry immediately via /retry-deploy without paying twice
    console.error('[contracts] post-checkout split deployment failed (retryable):', err instanceof Error ? err.message : err)
  }
  return true
}
