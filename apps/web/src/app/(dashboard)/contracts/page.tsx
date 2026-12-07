'use client'

import { Suspense, useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { useApi } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { rovingKeys, rovingTabIndex } from '@/lib/roving'
import { Breadcrumbs, PageHeader, PrimaryButton } from '@/components/ui'
import SponsorshipsWorkspace from '@/components/contracts/SponsorshipsWorkspace'
import CreatorVaultsWorkspace, { VAULT_KIND_LABELS } from '@/components/contracts/CreatorVaultsWorkspace'
import { ContractSharesCard } from '@/components/contracts/ContractSharesCard'
import { MutableSplitEditor } from '@/components/contracts/MutableSplitEditor'
import {
  ArrowUpRightIcon,
  CheckIcon,
  ContractsIcon,
  CopyIcon,
  MedalIcon,
  PlusIcon,
  ShieldIcon,
  TrashIcon,
} from '@/components/icons'
import {
  formatUsd,
  sendBrowserDistributeTx,
  shortAddr,
  statusBadgeClasses,
  statusLabel,
  type ContractsConfigResponse,
  type ContractsListResponse,
  type CreatorVaultView,
  type SplitChain,
  type SplitChainStateResponse,
  type SplitContractDetail,
  type SplitContractSummary,
  type SplitTokenBalance,
  type WaterfallNonPaybackBalance,
} from '@/lib/contracts'

interface DraftRecipientRow {
  key: string
  rawInput: string
  address: string
  inputLabel: string
  resolvedSource: 'address' | 'dcl' | 'ens'
  percent: string
  resolving: boolean
  error: string | null
}

interface DraftTrancheRow {
  key: string
  rawInput: string
  address: string
  inputLabel: string
  resolvedSource: 'address' | 'dcl' | 'ens'
  amount: string
  resolving: boolean
  error: string | null
}

function makeTranche(): DraftTrancheRow {
  return {
    key: `tr-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    rawInput: '',
    address: '',
    inputLabel: '',
    resolvedSource: 'address',
    amount: '',
    resolving: false,
    error: null,
  }
}

function makeRow(percent = ''): DraftRecipientRow {
  return {
    key: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    rawInput: '',
    address: '',
    inputLabel: '',
    resolvedSource: 'address',
    percent,
    resolving: false,
    error: null,
  }
}

function parsePercentBpsClient(raw: string): number | null {
  const s = raw.trim().replace(/%$/, '').trim()
  if (!/^\d+(?:\.\d{1,2})?$/.test(s)) return null
  const [w, f = ''] = s.split('.')
  const bps = Number.parseInt(w, 10) * 100 + Number.parseInt(f.padEnd(2, '0'), 10)
  if (!Number.isSafeInteger(bps) || bps < 1 || bps >= 10_000) return null
  return bps
}

function ContractsContent() {
  const api = useApi()
  const { user } = useAuth()
  const router = useRouter()
  const searchParams = useSearchParams()
  const selectedId = searchParams.get('id')
  const paymentQuery = searchParams.get('payment')
  const rawTab = searchParams.get('tab')
  const urlTab: 'contracts' | 'vaults' | 'sponsorships' =
    rawTab === 'sponsorships' ? 'sponsorships' : rawTab === 'vaults' ? 'vaults' : 'contracts'
  const newVaultParam = searchParams.get('new')
  const initialVaultKind =
    newVaultParam === 'vesting' ||
    newVaultParam === 'auto_swap' ||
    newVaultParam === 'prize_pool' ||
    newVaultParam === 'milestone_escrow'
      ? newVaultParam
      : null

  const [creatorOpen, setCreatorOpen] = useState(
    Boolean(rawTab === 'vaults' || rawTab === 'sponsorships' || initialVaultKind),
  )
  const [activeTab, setActiveTab] = useState<'contracts' | 'vaults' | 'sponsorships'>(urlTab)
  const [roleFilter, setRoleFilter] = useState<'all' | 'created' | 'receiving' | 'shared'>('all')
  const [selectedVaultId, setSelectedVaultId] = useState<string | null>(null)
  const [vaults, setVaults] = useState<{ created: CreatorVaultView[]; participating: CreatorVaultView[] }>({
    created: [],
    participating: [],
  })

  useEffect(() => {
    if (rawTab === 'vaults' || rawTab === 'sponsorships' || initialVaultKind) {
      setActiveTab(urlTab)
      setCreatorOpen(true)
    }
  }, [rawTab, urlTab, initialVaultKind])

  const openNewContractPicker = (tab: 'contracts' | 'vaults' | 'sponsorships' = 'contracts') => {
    setError(null)
    setNotice(null)
    setActiveTab(tab)
    setCreatorOpen(true)
  }

  const closeNewContractPicker = () => {
    setCreatorOpen(false)
    setWizardOpen(false)
    if (rawTab || newVaultParam) {
      router.replace('/contracts')
    }
  }

  const switchTab = (next: 'contracts' | 'vaults' | 'sponsorships') => {
    setActiveTab(next)
  }

  const [config, setConfig] = useState<ContractsConfigResponse | null>(null)
  const [list, setList] = useState<ContractsListResponse | null>(null)
  const [detail, setDetail] = useState<SplitContractDetail | null>(null)
  const [chainState, setChainState] = useState<SplitChainStateResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadingChain, setLoadingChain] = useState(false)
  const [customToken, setCustomToken] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const [distributingToken, setDistributingToken] = useState<string | null>(null)
  const [busyAction, setBusyAction] = useState(false)

  // Wizard state
  const [wizardOpen, setWizardOpen] = useState(false)
  const [wizardKind, setWizardKind] = useState<'split' | 'waterfall'>('split')
  const [wizardStep, setWizardStep] = useState<'edit' | 'review'>('edit')
  const [draftName, setDraftName] = useState('')
  const [draftDescription, setDraftDescription] = useState('')
  const [draftChain, setDraftChain] = useState<SplitChain>('polygon')
  const [draftAutoDistribute, setDraftAutoDistribute] = useState(true)
  const [draftIsMutable, setDraftIsMutable] = useState(false)
  const [controllerRawInput, setControllerRawInput] = useState('')
  const [controllerAddress, setControllerAddress] = useState('')
  const [controllerInputLabel, setControllerInputLabel] = useState('')
  const [controllerResolvedSource, setControllerResolvedSource] = useState<'address' | 'dcl' | 'ens'>('address')
  const [controllerResolving, setControllerResolving] = useState(false)
  const [controllerError, setControllerError] = useState<string | null>(null)
  const [togglingAuto, setTogglingAuto] = useState(false)
  const [rows, setRows] = useState<DraftRecipientRow[]>([makeRow('50'), makeRow('50')])
  // Waterfall pay-back-first state (LIV-169 + Multi-Tranche Waterfalls)
  const [tranches, setTranches] = useState<DraftTrancheRow[]>([makeTranche()])
  const [paybackRawInput, setPaybackRawInput] = useState('')
  const [paybackAddress, setPaybackAddress] = useState('')
  const [paybackInputLabel, setPaybackInputLabel] = useState('')
  const [paybackResolvedSource, setPaybackResolvedSource] = useState<'address' | 'dcl' | 'ens'>('address')
  const [paybackResolving, setPaybackResolving] = useState(false)
  const [paybackError, setPaybackError] = useState<string | null>(null)
  const [paybackToken, setPaybackToken] = useState('MANA')
  const [paybackAmount, setPaybackAmount] = useState('')
  const [createdDraft, setCreatedDraft] = useState<SplitContractDetail | null>(null)
  const [confirmImmutable, setConfirmImmutable] = useState(false)

  const copyText = useCallback(async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedKey(key)
      setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1600)
    } catch {
      // ignore clipboard errors
    }
  }, [])

  const loadOverview = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const [cfg, lst, vlt] = await Promise.all([
        api.getContractsConfig(),
        api.listContracts(),
        api.listCreatorVaults().catch(() => ({ created: [], participating: [] })),
      ])
      setConfig(cfg)
      setList(lst)
      setVaults(vlt)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load Contracts')
    } finally {
      setLoading(false)
    }
  }, [api])

  const loadChainState = useCallback(
    async (contractId: string, tokenAddr?: string) => {
      setLoadingChain(true)
      try {
        const state = await api.getSplitContractChain(contractId, tokenAddr)
        setChainState(state)
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to fetch on-chain balances')
      } finally {
        setLoadingChain(false)
      }
    },
    [api],
  )

  const loadDetail = useCallback(
    async (contractId: string) => {
      setLoading(true)
      setError(null)
      setChainState(null)
      try {
        const [cfg, res] = await Promise.all([
          api.getContractsConfig(),
          api.getSplitContract(contractId),
        ])
        setConfig(cfg)
        setDetail(res.contract)
        if (res.contract.status === 'deployed' && res.contract.contractAddress) {
          void loadChainState(res.contract.id)
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to load split contract')
        setDetail(null)
      } finally {
        setLoading(false)
      }
    },
    [api, loadChainState],
  )

  useEffect(() => {
    if (!user || user.trial) {
      setLoading(false)
      return
    }
    if (selectedId) {
      setWizardOpen(false)
      void loadDetail(selectedId)
    } else {
      setDetail(null)
      setChainState(null)
      void loadOverview()
    }
  }, [user, selectedId, loadDetail, loadOverview])

  useEffect(() => {
    if (paymentQuery === 'cancelled') {
      setNotice('Card checkout was cancelled. Your draft split is saved below if you want to finish deploying later.')
    } else if (paymentQuery && selectedId) {
      setNotice('Payment received — confirming on-chain deployment automatically…')
    }
  }, [paymentQuery, selectedId])

  useEffect(() => {
    if (!selectedId || !detail) return
    if (detail.status !== 'payment_pending' && detail.status !== 'deploying') return
    let ticks = 0
    const timer = window.setInterval(() => {
      ticks += 1
      if (ticks > 20) {
        window.clearInterval(timer)
        return
      }
      void api
        .getSplitContract(selectedId)
        .then((res) => {
          setDetail(res.contract)
          if (res.contract.status === 'deployed') {
            setNotice(`Deployed immutable split contract at ${res.contract.contractAddress}!`)
            void loadChainState(res.contract.id)
            window.clearInterval(timer)
          } else if (res.contract.status === 'failed') {
            window.clearInterval(timer)
          }
        })
        .catch(() => {})
    }, 3000)
    return () => window.clearInterval(timer)
  }, [selectedId, detail, api, loadChainState])

  const totalBps = useMemo(() => {
    let sum = 0
    for (const r of rows) {
      const bps = parsePercentBpsClient(r.percent)
      if (bps !== null) sum += bps
    }
    return sum
  }, [rows])

  const selectedChainCfg = useMemo(
    () => config?.chains.find((c) => c.id === draftChain) ?? config?.chains[0] ?? null,
    [config, draftChain],
  )

  // Keep paybackToken valid whenever the user switches chain in Waterfall mode
  useEffect(() => {
    if (!selectedChainCfg) return
    const exists = selectedChainCfg.tokens.some((t) => t.symbol === paybackToken)
    if (!exists) {
      const preferred =
        selectedChainCfg.tokens.find((t) => t.symbol === 'MANA') ??
        selectedChainCfg.tokens.find((t) => t.symbol === 'USDC') ??
        selectedChainCfg.tokens[0]
      if (preferred) setPaybackToken(preferred.symbol)
    }
  }, [selectedChainCfg, paybackToken])

  async function resolvePaybackRecipient(overrideInput?: string): Promise<{
    address: string
    inputLabel: string
    resolvedSource: 'address' | 'dcl' | 'ens'
  } | null> {
    const raw = (overrideInput ?? paybackRawInput).trim()
    if (!raw) return null
    setPaybackResolving(true)
    setPaybackError(null)
    try {
      const res = await api.resolveContractRecipient(raw)
      setPaybackAddress(res.address)
      setPaybackInputLabel(res.inputLabel)
      setPaybackResolvedSource(res.resolvedSource)
      setPaybackError(null)
      return res
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not resolve pay-back recipient'
      setPaybackAddress('')
      setPaybackError(msg)
      return null
    } finally {
      setPaybackResolving(false)
    }
  }

  async function resolveRow(rowKey: string, overrideInput?: string) {
    const target = rows.find((r) => r.key === rowKey)
    const raw = (overrideInput ?? target?.rawInput ?? '').trim()
    if (!raw) return

    setRows((prev) => prev.map((r) => (r.key === rowKey ? { ...r, resolving: true, error: null } : r)))
    try {
      const res = await api.resolveContractRecipient(raw)
      setRows((prev) =>
        prev.map((r) =>
          r.key === rowKey
            ? {
                ...r,
                address: res.address,
                inputLabel: res.inputLabel,
                resolvedSource: res.resolvedSource,
                resolving: false,
                error: null,
              }
            : r,
        ),
      )
    } catch (err) {
      setRows((prev) =>
        prev.map((r) =>
          r.key === rowKey
            ? {
                ...r,
                address: '',
                resolving: false,
                error: err instanceof Error ? err.message : 'Could not resolve recipient',
              }
            : r,
        ),
      )
    }
  }

  function splitEvenly() {
    const n = rows.length
    if (n < 2) return
    const baseBps = Math.floor(10_000 / n)
    const remainder = 10_000 - baseBps * n
    setRows((prev) =>
      prev.map((r, i) => ({
        ...r,
        percent: ((baseBps + (i < remainder ? 1 : 0)) / 100).toFixed(2),
      })),
    )
  }

  async function handleProceedToReview(e: React.FormEvent) {
    e.preventDefault()
    setError(null)
    setNotice(null)

    if (draftName.trim().length < 2) {
      setError(`Give your ${wizardKind === 'waterfall' ? 'waterfall' : 'split'} contract a name (at least 2 characters).`)
      return
    }
    if (rows.length < 2 || rows.length > 50) {
      setError('A split must have between 2 and 50 recipients.')
      return
    }

    // Resolve all waterfall tranches (1..10) if in Waterfall mode
    const workingTranches = [...tranches]
    if (wizardKind === 'waterfall') {
      if (workingTranches.length < 1 || workingTranches.length > 10) {
        setError('A waterfall must have between 1 and 10 sequential pay-back tranches.')
        return
      }
      for (let i = 0; i < workingTranches.length; i++) {
        if (!workingTranches[i].address && workingTranches[i].rawInput.trim()) {
          try {
            const res = await api.resolveContractRecipient(workingTranches[i].rawInput.trim())
            workingTranches[i] = {
              ...workingTranches[i],
              address: res.address,
              inputLabel: res.inputLabel,
              resolvedSource: res.resolvedSource,
              error: null,
            }
          } catch (err) {
            workingTranches[i] = {
              ...workingTranches[i],
              error: err instanceof Error ? err.message : 'Could not resolve recipient',
            }
            setTranches(workingTranches)
            setError(`Tranche #${i + 1}: ${workingTranches[i].error}`)
            return
          }
        }
        if (!workingTranches[i].address) {
          setError(`Enter and resolve a wallet address for Tranche #${i + 1}.`)
          return
        }
        const cleanAmt = workingTranches[i].amount.trim().replace(/,/g, '')
        if (!/^\d+(?:\.\d+)?$/.test(cleanAmt) || Number(cleanAmt) <= 0) {
          setError(`Tranche #${i + 1}: Enter a positive pay-back amount in ${paybackToken}.`)
          return
        }
      }
      setTranches(workingTranches)
    }

    // Resolve controller address if Mutable Studio Split is enabled
    let resolvedCtrlAddr = controllerAddress
    let resolvedCtrlLabel = controllerInputLabel
    let resolvedCtrlSource = controllerResolvedSource
    if (draftIsMutable) {
      if (!resolvedCtrlAddr && controllerRawInput.trim()) {
        try {
          setControllerResolving(true)
          const res = await api.resolveContractRecipient(controllerRawInput.trim())
          resolvedCtrlAddr = res.address
          resolvedCtrlLabel = res.inputLabel
          resolvedCtrlSource = res.resolvedSource
          setControllerAddress(res.address)
          setControllerInputLabel(res.inputLabel)
          setControllerResolvedSource(res.resolvedSource)
          setControllerError(null)
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Could not resolve controller wallet'
          setControllerError(msg)
          setError(`Controller wallet: ${msg}`)
          return
        } finally {
          setControllerResolving(false)
        }
      }
      if (!resolvedCtrlAddr) {
        setError('Enter and resolve the controller wallet or Safe multisig address for a Mutable Studio Split.')
        return
      }
    }

    // Resolve any rows that have rawInput typed but haven't been resolved yet
    const working = [...rows]
    for (let i = 0; i < working.length; i++) {
      if (!working[i].address && working[i].rawInput.trim()) {
        try {
          const res = await api.resolveContractRecipient(working[i].rawInput.trim())
          working[i] = {
            ...working[i],
            address: res.address,
            inputLabel: res.inputLabel,
            resolvedSource: res.resolvedSource,
            error: null,
          }
        } catch (err) {
          working[i] = {
            ...working[i],
            error: err instanceof Error ? err.message : 'Could not resolve recipient',
          }
          setRows(working)
          setError(`Recipient #${i + 1}: ${working[i].error}`)
          return
        }
      }
    }
    setRows(working)

    if (working.some((r) => !r.address)) {
      setError('Resolve every recipient to a valid 0x wallet address before continuing.')
      return
    }
    if (totalBps !== 10_000) {
      setError(`Percentages must add up to exactly 100.00% (currently ${(totalBps / 100).toFixed(2)}%).`)
      return
    }

    setBusyAction(true)
    try {
      const res = await api.createSplitContract({
        kind: wizardKind,
        name: draftName.trim(),
        description: draftDescription.trim(),
        chain: draftChain,
        autoDistribute: draftAutoDistribute,
        isMutable: draftIsMutable,
        ...(draftIsMutable
          ? {
              controller: {
                address: resolvedCtrlAddr,
                inputLabel: resolvedCtrlLabel,
                resolvedSource: resolvedCtrlSource,
              },
            }
          : {}),
        recipients: working.map((r) => ({
          address: r.address,
          percent: r.percent,
          inputLabel: r.inputLabel,
          resolvedSource: r.resolvedSource,
        })),
        ...(wizardKind === 'waterfall'
          ? {
              waterfall: {
                paybackToken,
                tranches: workingTranches.map((t) => ({
                  recipient: t.address,
                  inputLabel: t.inputLabel,
                  resolvedSource: t.resolvedSource,
                  amount: t.amount.trim().replace(/,/g, ''),
                })),
              },
            }
          : {}),
      })
      setCreatedDraft(res.contract)
      setConfirmImmutable(false)
      setWizardStep('review')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create contract draft')
    } finally {
      setBusyAction(false)
    }
  }

  async function handleDeploy(contract: SplitContractDetail, method: 'card' | 'credit' | 'admin') {
    if (!confirmImmutable) {
      setError('Check the confirmation box acknowledging that this contract can never be changed.')
      return
    }
    setBusyAction(true)
    setError(null)
    setNotice(null)
    try {
      const res = await api.checkoutSplitContract(contract.id, { method, confirmImmutable: true })
      if (res.kind === 'stripe_redirect') {
        window.location.href = res.url
        return
      }
      const deployedAddr = res.primaryAddress ?? res.waterfallAddress ?? res.contractAddress
      setNotice(
        `Deployed immutable ${contract.kind === 'waterfall' ? 'waterfall' : 'split'} contract at ${deployedAddr}!`,
      )
      setWizardOpen(false)
      setCreatorOpen(false)
      setCreatedDraft(null)
      router.push(`/contracts?id=${contract.id}`)
      void loadDetail(contract.id)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Deployment failed')
    } finally {
      setBusyAction(false)
    }
  }

  async function handleRetryDeploy(contractId: string) {
    setBusyAction(true)
    setError(null)
    setNotice(null)
    try {
      const res = await api.retrySplitContractDeploy(contractId)
      setNotice(`Contract deployed at ${res.primaryAddress ?? res.waterfallAddress ?? res.contractAddress}!`)
      await loadDetail(contractId)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Retry failed')
    } finally {
      setBusyAction(false)
    }
  }

  async function handleDeleteDraft(contractId: string) {
    setBusyAction(true)
    setError(null)
    try {
      await api.deleteSplitContract(contractId)
      setNotice('Draft contract deleted.')
      router.push('/contracts')
      await loadOverview()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete draft')
    } finally {
      setBusyAction(false)
    }
  }

  async function handleToggleAutoDistribute(contractId: string, nextValue: boolean) {
    setTogglingAuto(true)
    setError(null)
    setNotice(null)
    try {
      const res = await api.updateSplitContractSettings(contractId, { autoDistribute: nextValue })
      setDetail(res.contract)
      setNotice(
        nextValue
          ? 'Auto-Distribute enabled! Virvi will automatically distribute incoming funds once they clear the dust floor.'
          : 'Auto-Distribute paused. Funds will wait in the contract until someone presses Distribute.',
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update Auto-Distribute setting.')
    } finally {
      setTogglingAuto(false)
    }
  }

  async function handleDistribute(bal: SplitTokenBalance) {
    if (!detail?.contractAddress) return
    setDistributingToken(bal.address)
    setError(null)
    setNotice(null)
    try {
      const { txHash } = await sendBrowserDistributeTx({
        chain: detail.chain,
        contractAddress: detail.contractAddress,
        calldata: bal.distributeCalldata,
      })
      setNotice(`Distribute transaction submitted (${shortAddr(txHash)})! Balances will update once confirmed on-chain.`)
      setTimeout(() => {
        void loadChainState(detail.id, customToken)
      }, 6000)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to submit Distribute transaction')
    } finally {
      setDistributingToken(null)
    }
  }

  async function handleWaterfallDistribute() {
    if (!detail?.waterfall?.address || !chainState?.waterfall) return
    setDistributingToken('waterfall-main')
    setError(null)
    setNotice(null)
    try {
      const { txHash } = await sendBrowserDistributeTx({
        chain: detail.chain,
        contractAddress: detail.waterfall.address,
        calldata: chainState.waterfall.distributeCalldata,
      })
      setNotice(`Waterfall distribution submitted (${shortAddr(txHash)})! Pay-back progress will update once confirmed on-chain.`)
      setTimeout(() => {
        void loadChainState(detail.id, customToken)
      }, 6000)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to submit Waterfall Distribute transaction')
    } finally {
      setDistributingToken(null)
    }
  }

  async function handleRecoverNonPayback(nb: WaterfallNonPaybackBalance) {
    if (!detail?.waterfall?.address) return
    setDistributingToken(`recover-${nb.address}`)
    setError(null)
    setNotice(null)
    try {
      const { txHash } = await sendBrowserDistributeTx({
        chain: detail.chain,
        contractAddress: detail.waterfall.address,
        calldata: nb.recoverCalldata,
      })
      setNotice(`Forwarding ${nb.formattedBalance} ${nb.symbol} straight to the downstream split (${shortAddr(txHash)})!`)
      setTimeout(() => {
        void loadChainState(detail.id, customToken)
      }, 6000)
    } catch (err) {
      setError(err instanceof Error ? err.message : `Unable to forward ${nb.symbol} to the split`)
    } finally {
      setDistributingToken(null)
    }
  }

  async function resolveTrancheRow(key: string) {
    const row = tranches.find((t) => t.key === key)
    if (!row || !row.rawInput.trim()) return
    setTranches((prev) => prev.map((t) => (t.key === key ? { ...t, resolving: true, error: null } : t)))
    try {
      const res = await api.resolveContractRecipient(row.rawInput.trim())
      setTranches((prev) =>
        prev.map((t) =>
          t.key === key
            ? {
                ...t,
                address: res.address,
                inputLabel: res.inputLabel,
                resolvedSource: res.resolvedSource,
                resolving: false,
                error: null,
              }
            : t,
        ),
      )
    } catch (err) {
      setTranches((prev) =>
        prev.map((t) =>
          t.key === key
            ? { ...t, resolving: false, error: err instanceof Error ? err.message : 'Unable to resolve address' }
            : t,
        ),
      )
    }
  }

  async function resolveController() {
    const raw = controllerRawInput.trim()
    if (!raw) return
    setControllerResolving(true)
    setControllerError(null)
    try {
      const res = await api.resolveContractRecipient(raw)
      setControllerAddress(res.address)
      setControllerInputLabel(res.inputLabel)
      setControllerResolvedSource(res.resolvedSource)
    } catch (err) {
      setControllerAddress('')
      setControllerError(err instanceof Error ? err.message : 'Unable to resolve controller address')
    } finally {
      setControllerResolving(false)
    }
  }

  function openWizard(kind: 'split' | 'waterfall', opts?: { mutable?: boolean }) {
    setError(null)
    setNotice(null)
    setWizardKind(kind)
    setDraftName('')
    setDraftDescription('')
    setDraftChain('polygon')
    setDraftIsMutable(Boolean(opts?.mutable))
    setControllerRawInput('')
    setControllerAddress('')
    setControllerInputLabel('')
    setControllerResolvedSource('address')
    setControllerError(null)
    setRows([makeRow('50'), makeRow('50')])
    setTranches([makeTranche()])
    setPaybackRawInput('')
    setPaybackAddress('')
    setPaybackInputLabel('')
    setPaybackResolvedSource('address')
    setPaybackError(null)
    setPaybackToken('MANA')
    setPaybackAmount('')
    setCreatedDraft(null)
    setConfirmImmutable(false)
    setWizardStep('edit')
    setWizardOpen(true)
  }

  if (user?.trial) {
    return (
      <div className="mx-auto max-w-4xl space-y-4">
        <h1 className="text-2xl font-bold text-white">Contracts</h1>
        <div className="rounded-2xl border border-gray-800 bg-gray-900/70 p-6 text-sm text-gray-300">
          Create a free Virvi account to deploy immutable revenue-sharing split contracts on Polygon and Base.
        </div>
      </div>
    )
  }

  // ── Detail View (/contracts?id=<uuid>) ───────────────────────────────────
  if (selectedId) {
    return (
      <div className="mx-auto max-w-5xl space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Breadcrumbs
            className="mb-0"
            crumbs={['Workspace', { label: 'Contracts', href: '/contracts' }, detail?.name ?? 'Contract']}
          />
          {detail?.canDelete && (
            <button
              type="button"
              disabled={busyAction}
              onClick={() => handleDeleteDraft(detail.id)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-red-900/70 bg-red-950/40 px-3 py-1.5 text-xs font-medium text-red-300 hover:bg-red-900/50 disabled:opacity-50"
            >
              <TrashIcon size={14} /> Delete Draft
            </button>
          )}
        </div>

        {error && (
          <p role="alert" className="rounded-xl border border-red-800 bg-red-950/50 p-3.5 text-sm text-red-200">
            {error}
          </p>
        )}
        {notice && (
          <p role="status" className="rounded-xl border border-emerald-800 bg-emerald-950/50 p-3.5 text-sm text-emerald-200">
            {notice}
          </p>
        )}

        {loading || !detail ? (
          <div className="rounded-2xl border border-gray-800 bg-gray-900/60 p-8 text-center text-sm text-gray-400">
            {loading ? 'Loading split contract…' : 'Split contract not found.'}
          </div>
        ) : (
          <>
            {/* Header Card */}
            <section className="rounded-2xl border border-gray-800 bg-gray-900/70 p-6">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`rounded-full border px-2.5 py-0.5 text-xs font-medium ${statusBadgeClasses(detail.status)}`}>
                      {statusLabel(detail.status)}
                    </span>
                    <span
                      className={`rounded-full border px-2.5 py-0.5 text-xs font-medium ${
                        detail.kind === 'waterfall'
                          ? 'border-indigo-700/80 bg-indigo-950/70 text-indigo-200'
                          : 'border-blue-800/80 bg-blue-950/60 text-blue-200'
                      }`}
                    >
                      {detail.kind === 'waterfall' ? 'Pay-Back-Then-Split Waterfall' : 'Beneficiary Split'}
                    </span>
                    <span className="rounded-full border border-gray-700 bg-gray-800 px-2.5 py-0.5 text-xs font-medium text-gray-200">
                      {detail.chainLabel}
                    </span>
                    {detail.isMutable ? (
                      <span className="rounded-full border border-amber-700/80 bg-amber-950/60 px-2.5 py-0.5 text-xs font-semibold text-amber-200">
                        Mutable · Controller {detail.controllerInputLabel || shortAddr(detail.controllerAddress)}
                      </span>
                    ) : (
                      <span className="rounded-full border border-cyan-800/80 bg-cyan-950/50 px-2.5 py-0.5 text-xs font-medium text-cyan-200">
                        0xSplits · Immutable · 0% Virvi Cut
                      </span>
                    )}
                    {detail.isPaybackRecipient && (
                      <span className="rounded-full border border-amber-700/80 bg-amber-950/60 px-2.5 py-0.5 text-xs font-medium text-amber-200">
                        Pay-Back First Recipient
                      </span>
                    )}
                    {detail.mySharePercent && (
                      <span className="rounded-full border border-purple-700/80 bg-purple-950/60 px-2.5 py-0.5 text-xs font-medium text-purple-200">
                        Your Split Share: {detail.mySharePercent}%
                      </span>
                    )}
                    {detail.shareRole && (
                      <span className="rounded-full border border-emerald-700/80 bg-emerald-950/60 px-2.5 py-0.5 text-xs font-medium text-emerald-200">
                        {detail.shareRole === 'distributor' ? 'Shared · View & Distribute' : 'Shared · View Only'}
                      </span>
                    )}
                    {detail.autoDistribute && (
                      <span className="rounded-full border border-teal-700/80 bg-teal-950/60 px-2.5 py-0.5 text-xs font-medium text-teal-200">
                        Auto-Distribute ON
                      </span>
                    )}
                  </div>
                  <h1 className="mt-3 text-2xl font-bold text-white">{detail.name}</h1>
                  {detail.description && <p className="mt-1 text-sm text-gray-400">{detail.description}</p>}
                </div>
                {detail.canRetryDeploy && (
                  <button
                    type="button"
                    disabled={busyAction}
                    onClick={() => handleRetryDeploy(detail.id)}
                    className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
                  >
                    {busyAction ? 'Retrying…' : 'Retry On-Chain Deploy'}
                  </button>
                )}
              </div>

              {detail.deployError && (
                <p className="mt-4 rounded-xl border border-red-800/70 bg-red-950/30 p-3 text-xs text-red-200">
                  Last deploy error: {detail.deployError}
                </p>
              )}

              {/* Unpaid Draft Checkout Box */}
              {(detail.status === 'draft' || (detail.status === 'failed' && !detail.canRetryDeploy)) && (detail.role === 'owner' || detail.role === 'both') && (
                <div className="mt-5 rounded-xl border border-amber-800/70 bg-amber-950/20 p-4 space-y-4">
                  <p className="text-xs leading-relaxed text-amber-200">
                    <strong>Warning — Immutable once deployed:</strong>{' '}
                    {detail.kind === 'waterfall'
                      ? 'The pay-back recipient, pay-back amount, pay-back token, and downstream split percentages can never be changed.'
                      : 'Recipients and percentages can never be changed.'}{' '}
                    Neither Virvi nor you will have an admin key to alter or freeze this contract. Deployment fee:{' '}
                    <strong className="text-white">{formatUsd(detail.quote.amountCents)}</strong> (Virvi takes 0% of funds received).
                  </p>
                  <label className="flex items-start gap-2.5 text-xs text-gray-200">
                    <input
                      type="checkbox"
                      checked={confirmImmutable}
                      onChange={(e) => setConfirmImmutable(e.target.checked)}
                      className="mt-0.5 rounded border-gray-600 bg-gray-900"
                    />
                    <span>
                      I have verified every wallet address
                      {detail.kind === 'waterfall' ? ', the pay-back amount and token,' : ''} and split percentage and
                      understand this contract is permanent.
                    </span>
                  </label>
                  <div className="flex flex-wrap gap-2">
                    {detail.quote.isTestnet ? (
                      <button
                        type="button"
                        disabled={busyAction || !confirmImmutable}
                        onClick={() => handleDeploy(detail, 'credit')}
                        className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
                      >
                        {busyAction ? 'Deploying…' : 'Deploy Free on Base Sepolia'}
                      </button>
                    ) : (
                      <>
                        {config?.isAdmin && (
                          <button
                            type="button"
                            disabled={busyAction || !confirmImmutable || !config?.deployerReady}
                            onClick={() => handleDeploy(detail, 'admin')}
                            className="rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                          >
                            {busyAction ? 'Deploying…' : `Deploy Free on ${detail.chainLabel} (Admin)`}
                          </button>
                        )}
                        {(config?.creditCents ?? 0) > 0 && (
                          <button
                            type="button"
                            disabled={busyAction || !confirmImmutable || (config?.creditCents ?? 0) < detail.quote.amountCents}
                            onClick={() => handleDeploy(detail, 'credit')}
                            className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
                          >
                            {busyAction
                              ? 'Deploying…'
                              : `Use Account Credit ($${((config?.creditCents ?? 0) / 100).toFixed(2)} available)`}
                          </button>
                        )}
                        {config?.cardCheckoutEnabled && (
                          <button
                            type="button"
                            disabled={busyAction || !confirmImmutable}
                            onClick={() => handleDeploy(detail, 'card')}
                            className={`rounded-lg px-4 py-2 text-xs font-semibold text-white disabled:opacity-50 ${
                              config?.isAdmin
                                ? 'border border-gray-700 bg-gray-800 hover:bg-gray-700'
                                : 'bg-blue-600 hover:bg-blue-500'
                            }`}
                          >
                            Pay {formatUsd(detail.quote.amountCents)} by Card (Stripe)
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>
              )}

              {/* Deployed Address, QR Code & Usage Guide */}
              {detail.status === 'deployed' && (detail.primaryAddress ?? detail.contractAddress) && (
                <div className="mt-6 grid gap-5 lg:grid-cols-[1fr,220px]">
                  <div className="space-y-4">
                    <div className="rounded-xl border border-gray-800 bg-gray-950/70 p-4">
                      <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-400">
                        {detail.kind === 'waterfall'
                          ? `Waterfall Payment Address (${detail.chainLabel}) — Send & Point Payouts Here`
                          : `Split Contract Address (${detail.chainLabel})`}
                      </p>
                      <div className="mt-1.5 flex flex-wrap items-center gap-2">
                        <code className="break-all font-mono text-sm text-cyan-300">
                          {detail.primaryAddress ?? detail.contractAddress}
                        </code>
                        <button
                          type="button"
                          onClick={() => copyText((detail.primaryAddress ?? detail.contractAddress)!, 'addr')}
                          className="inline-flex items-center gap-1 rounded-lg border border-gray-700 bg-gray-800 px-2.5 py-1 text-xs font-medium text-gray-200 hover:bg-gray-700"
                        >
                          {copiedKey === 'addr' ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
                          {copiedKey === 'addr' ? 'Copied' : 'Copy'}
                        </button>
                      </div>
                      <div className="mt-3 flex flex-wrap items-center gap-4 text-xs">
                        {(detail.primaryExplorerUrl ?? detail.explorerAddressUrl) && (
                          <a
                            href={(detail.primaryExplorerUrl ?? detail.explorerAddressUrl)!}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-blue-300 underline underline-offset-2 hover:text-white"
                          >
                            Block Explorer <ArrowUpRightIcon size={13} />
                          </a>
                        )}
                        {detail.splitsAppUrl && (
                          <a
                            href={detail.splitsAppUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-blue-300 underline underline-offset-2 hover:text-white"
                          >
                            Verify on Splits.org <ArrowUpRightIcon size={13} />
                          </a>
                        )}
                        {(detail.waterfall?.explorerTxUrl ?? detail.explorerTxUrl) && (
                          <a
                            href={(detail.waterfall?.explorerTxUrl ?? detail.explorerTxUrl)!}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-gray-400 underline underline-offset-2 hover:text-white"
                          >
                            Deploy Tx ({shortAddr(detail.waterfall?.txHash ?? detail.deployTxHash)}) <ArrowUpRightIcon size={13} />
                          </a>
                        )}
                      </div>

                      {detail.kind === 'waterfall' && detail.contractAddress && (
                        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-gray-800/80 pt-3 text-xs text-gray-400">
                          <div className="min-w-0">
                            <span className="text-gray-300">Paired Downstream Split:</span>{' '}
                            <code className="break-all font-mono text-gray-300">{detail.contractAddress}</code>
                          </div>
                          <div className="flex items-center gap-3">
                            {detail.explorerAddressUrl && (
                              <a
                                href={detail.explorerAddressUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="text-blue-300 underline underline-offset-2 hover:text-white"
                              >
                                Explorer
                              </a>
                            )}
                            {detail.splitSplitsAppUrl && (
                              <a
                                href={detail.splitSplitsAppUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="text-blue-300 underline underline-offset-2 hover:text-white"
                              >
                                Splits.org
                              </a>
                            )}
                          </div>
                        </div>
                      )}
                    </div>

                    <div className="rounded-xl border border-gray-800 bg-gray-950/60 p-4 text-xs text-gray-300">
                      <h2 className="text-sm font-semibold text-white">
                        {detail.kind === 'waterfall' ? 'How This Pay-Back-Then-Split Waterfall Works' : 'How to Use This Split Address'}
                      </h2>
                      <ul className="mt-2 space-y-1.5 text-gray-400">
                        <li>
                          <strong className="text-gray-200">Decentraland Wearables:</strong> Paste{' '}
                          {detail.kind === 'waterfall' ? 'the Waterfall Payment Address above' : 'this address'} into the{' '}
                          <em>Beneficiary</em> field in the Decentraland Builder so primary sales &amp; royalties route here automatically.
                        </li>
                        {detail.kind === 'waterfall' && detail.waterfall ? (
                          <>
                            <li>
                              <strong className="text-gray-200">Pay-Back Threshold:</strong> The first{' '}
                              <strong className="text-white">
                                {detail.waterfall.paybackAmountDisplay} {detail.waterfall.paybackTokenSymbol}
                              </strong>{' '}
                              goes 100% to {detail.waterfall.paybackInputLabel || shortAddr(detail.waterfall.paybackRecipient)}.
                              Any payment that crosses the line is split automatically between finishing payback and the downstream split.
                            </li>
                            <li>
                              <strong className="text-gray-200">Other Tokens Skip Pay-Back:</strong> Any token other than{' '}
                              <strong className="text-white">{detail.waterfall.paybackTokenSymbol}</strong> forwards straight
                              to the downstream split without counting toward payback.
                            </li>
                          </>
                        ) : (
                          <>
                            <li>
                              <strong className="text-gray-200">Donations &amp; Tips:</strong> Share the address or QR code directly, or use it as your scene&apos;s tip jar address.
                            </li>
                            <li>
                              <strong className="text-gray-200">Any {detail.chainLabel} Payout:</strong> Works for marketplace sales, grants, ticket sales, or any ERC-20 / native transfer.
                            </li>
                          </>
                        )}
                      </ul>
                    </div>
                  </div>

                  {detail.qrCodeDataUrl && (
                    <div className="flex flex-col items-center justify-center rounded-xl border border-gray-800 bg-gray-950/70 p-4">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={detail.qrCodeDataUrl}
                        alt={`QR code for contract ${detail.primaryAddress ?? detail.contractAddress}`}
                        className="h-44 w-44 rounded-lg bg-white p-1.5"
                      />
                      <span className="mt-2 text-[11px] text-gray-400">Scan to send {detail.chainLabel} funds</span>
                    </div>
                  )}
                </div>
              )}
            </section>

            {/* Waterfall Pay-Back Progress & Distribution Card (LIV-169) */}
            {detail.status === 'deployed' && detail.kind === 'waterfall' && detail.waterfall && (
              <section aria-labelledby="waterfall-progress-heading" className="rounded-2xl border border-indigo-900/70 bg-gray-900/70 p-6 space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 id="waterfall-progress-heading" className="text-lg font-semibold text-white">
                        Pay-Back Progress ({detail.waterfall.paybackTokenSymbol})
                      </h2>
                      {chainState?.waterfall && (
                        <span
                          className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
                            chainState.waterfall.paybackComplete
                              ? 'border-emerald-700 bg-emerald-950/70 text-emerald-300'
                              : 'border-indigo-700 bg-indigo-950/70 text-indigo-200'
                          }`}
                        >
                          {chainState.waterfall.paybackComplete
                            ? 'Pay-Back Complete — Routing 100% to Split'
                            : `${chainState.waterfall.progressPercent.toFixed(2)}% Paid Back`}
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 text-xs text-gray-400">
                      Read live from the immutable 0xSplits WaterfallModule on {detail.chainLabel}. Anyone can press{' '}
                      <strong>Distribute Waterfall</strong> to send waiting funds to the pay-back recipient and/or downstream split.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={loadingChain}
                    onClick={() => loadChainState(detail.id, customToken)}
                    className="rounded-lg border border-gray-700 bg-gray-800 px-3 py-1.5 text-xs font-medium text-gray-200 hover:bg-gray-700 disabled:opacity-50"
                  >
                    {loadingChain ? 'Refreshing…' : 'Refresh On-Chain'}
                  </button>
                </div>

                {chainState?.waterfall ? (
                  <>
                    <div className="space-y-2">
                      <div className="h-3 w-full overflow-hidden rounded-full bg-gray-800">
                        <div
                          className={`h-full transition-all ${
                            chainState.waterfall.paybackComplete ? 'bg-emerald-500' : 'bg-indigo-500'
                          }`}
                          style={{ width: `${Math.min(100, Math.max(0, chainState.waterfall.progressPercent))}%` }}
                        />
                      </div>
                      <dl className="grid gap-3 sm:grid-cols-4">
                        <div className="rounded-xl border border-gray-800 bg-gray-950/70 p-3.5">
                          <dt className="text-[11px] uppercase text-gray-400">Paid Back So Far</dt>
                          <dd className="mt-1 font-mono text-base font-bold text-emerald-300">
                            {chainState.waterfall.formattedPaidBack} {chainState.waterfall.paybackTokenSymbol}
                          </dd>
                        </div>
                        <div className="rounded-xl border border-gray-800 bg-gray-950/70 p-3.5">
                          <dt className="text-[11px] uppercase text-gray-400">Remaining to Pay Back</dt>
                          <dd className="mt-1 font-mono text-base font-bold text-amber-200">
                            {chainState.waterfall.formattedRemainingPayback} {chainState.waterfall.paybackTokenSymbol}
                          </dd>
                        </div>
                        <div className="rounded-xl border border-gray-800 bg-gray-950/70 p-3.5">
                          <dt className="text-[11px] uppercase text-gray-400">Pay-Back Target</dt>
                          <dd className="mt-1 font-mono text-base font-bold text-white">
                            {chainState.waterfall.formattedThreshold} {chainState.waterfall.paybackTokenSymbol}
                          </dd>
                        </div>
                        <div className="rounded-xl border border-gray-800 bg-gray-950/70 p-3.5">
                          <dt className="text-[11px] uppercase text-gray-400">Waiting in Waterfall</dt>
                          <dd className="mt-1 font-mono text-base font-bold text-cyan-300">
                            {chainState.waterfall.formattedWaitingPayback} {chainState.waterfall.paybackTokenSymbol}
                          </dd>
                        </div>
                      </dl>
                    </div>

                    {/* Multi-Tranche Breakdown (shown when waterfall has multiple sequential payback tiers) */}
                    {(chainState.waterfall.trancheProgress?.length ?? 0) > 1 && (
                      <div className="space-y-2">
                        <p className="text-xs font-semibold uppercase tracking-wide text-indigo-300">
                          Sequential Pay-Back Tranches ({chainState.waterfall.trancheProgress!.length})
                        </p>
                        {chainState.waterfall.trancheProgress!.map((t, idx) => (
                          <div
                            key={`${t.address}-${idx}`}
                            className="rounded-xl border border-gray-800 bg-gray-950/70 p-3 space-y-1.5"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="rounded bg-indigo-950 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-indigo-300">
                                  #{idx + 1}
                                </span>
                                <span className="font-semibold text-white">{t.inputLabel || shortAddr(t.address)}</span>
                                <code className="font-mono text-[11px] text-gray-400">{shortAddr(t.address)}</code>
                              </div>
                              <div className="flex items-center gap-2">
                                <span className="font-mono text-gray-200">
                                  {t.formattedPaid} / {t.amountDisplay} {chainState.waterfall!.paybackTokenSymbol}
                                </span>
                                <span
                                  className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                                    t.status === 'paid'
                                      ? 'border-emerald-800 bg-emerald-950/70 text-emerald-300'
                                      : t.status === 'in_progress'
                                        ? 'border-indigo-700 bg-indigo-950/70 text-indigo-200'
                                        : 'border-gray-700 bg-gray-900 text-gray-400'
                                  }`}
                                >
                                  {t.status === 'paid' ? 'Paid' : t.status === 'in_progress' ? 'Active' : 'Queued'}
                                </span>
                              </div>
                            </div>
                            <div className="h-1.5 w-full overflow-hidden rounded-full bg-gray-800">
                              <div
                                className={`h-full transition-all ${
                                  t.status === 'paid' ? 'bg-emerald-500' : 'bg-indigo-500'
                                }`}
                                style={{ width: `${Math.min(100, Math.max(0, t.progressPercent))}%` }}
                              />
                            </div>
                          </div>
                        ))}
                      </div>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-gray-800 bg-gray-950/70 p-4">
                      <div className="text-xs text-gray-300">
                        <strong className="text-white">Step 1 · Release Waterfall Funds:</strong> Pushes waiting{' '}
                        {chainState.waterfall.paybackTokenSymbol} to the pay-back recipient (until{' '}
                        {chainState.waterfall.formattedThreshold} {chainState.waterfall.paybackTokenSymbol} is reached) and
                        sends any overflow to the downstream split.
                      </div>
                      <button
                        type="button"
                        disabled={!chainState.waterfall.hasWaitingPayback || distributingToken === 'waterfall-main'}
                        onClick={() => handleWaterfallDistribute()}
                        className="shrink-0 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500 disabled:cursor-not-allowed disabled:bg-gray-800 disabled:text-gray-500"
                      >
                        {distributingToken === 'waterfall-main'
                          ? 'Confirm in Wallet…'
                          : chainState.waterfall.hasWaitingPayback
                            ? `Distribute Waterfall (${chainState.waterfall.formattedWaitingPayback} ${chainState.waterfall.paybackTokenSymbol})`
                            : 'Nothing Waiting in Waterfall'}
                      </button>
                    </div>

                    {chainState.waterfall.nonPaybackBalances.length > 0 && (
                      <div className="rounded-xl border border-amber-800/70 bg-amber-950/20 p-4 space-y-3">
                        <p className="text-xs text-amber-200">
                          <strong>Non-Payback Tokens Received:</strong> These tokens are not{' '}
                          {chainState.waterfall.paybackTokenSymbol}, so they do <em>not</em> count toward the pay-back
                          threshold. Forward them straight to the downstream split below.
                        </p>
                        <div className="space-y-2">
                          {chainState.waterfall.nonPaybackBalances.map((nb) => (
                            <div
                              key={nb.address}
                              className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-gray-800 bg-gray-950/80 p-3"
                            >
                              <span className="font-mono text-sm font-bold text-white">
                                {nb.formattedBalance} {nb.symbol}{' '}
                                <span className="text-xs font-normal text-gray-400">({nb.name})</span>
                              </span>
                              <button
                                type="button"
                                disabled={distributingToken === `recover-${nb.address}`}
                                onClick={() => handleRecoverNonPayback(nb)}
                                className="rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
                              >
                                {distributingToken === `recover-${nb.address}`
                                  ? 'Confirm in Wallet…'
                                  : `Forward ${nb.symbol} to Split`}
                              </button>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </>
                ) : (
                  <div className="rounded-xl border border-gray-800 bg-gray-950/60 p-6 text-center text-xs text-gray-400">
                    Reading live pay-back progress from {detail.chainLabel}…
                  </div>
                )}
              </section>
            )}

            {/* Live Balances & One-Click Distribute */}
            {detail.status === 'deployed' && detail.contractAddress && (
              <section aria-labelledby="split-balances-heading" className="rounded-2xl border border-gray-800 bg-gray-900/70 p-6">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 id="split-balances-heading" className="text-lg font-semibold text-white">
                      {detail.kind === 'waterfall' ? 'Downstream Split Balances & Payouts' : 'Waiting Balances & Payouts'}
                    </h2>
                    <p className="mt-0.5 text-xs text-gray-400">
                      Anyone — creator or recipient — can press <strong>Distribute</strong> to send every split recipient
                      their exact share directly to their wallet in one transaction.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={loadingChain}
                    onClick={() => loadChainState(detail.id, customToken)}
                    className="rounded-lg border border-gray-700 bg-gray-800 px-3 py-1.5 text-xs font-medium text-gray-200 hover:bg-gray-700 disabled:opacity-50"
                  >
                    {loadingChain ? 'Refreshing…' : 'Refresh On-Chain'}
                  </button>
                </div>

                {/* Auto-Distribute Control Bar */}
                <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-gray-800 bg-gray-950/70 px-4 py-3 text-xs">
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-white">Automatic Distribution</span>
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                          detail.autoDistribute
                            ? 'border-emerald-700 bg-emerald-950/70 text-emerald-300'
                            : 'border-gray-700 bg-gray-800 text-gray-300'
                        }`}
                      >
                        {detail.autoDistribute ? 'ON' : 'OFF'}
                      </span>
                    </div>
                    <p className="text-gray-400">
                      {detail.autoDistribute
                        ? 'Virvi checks this contract every minute and distributes funds automatically once a token clears the dust floor (1 MANA, $1 USDC, 1 POL, or 0.0005 ETH).'
                        : 'Turn on to automatically split and send incoming funds to beneficiaries as soon as money hits this contract.'}
                    </p>
                    {detail.lastAutoDistributeAt && (
                      <p className="text-[11px] text-gray-400">
                        Last auto-payout: {new Date(detail.lastAutoDistributeAt).toLocaleString()}
                        {detail.lastAutoDistributeTxUrl && detail.lastAutoDistributeTx && (
                          <>
                            {' · '}
                            <a
                              href={detail.lastAutoDistributeTxUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="text-blue-300 underline hover:text-white"
                            >
                              Tx {shortAddr(detail.lastAutoDistributeTx)} ↗
                            </a>
                          </>
                        )}
                      </p>
                    )}
                    {detail.lastAutoDistributeError && detail.autoDistribute && (
                      <p className="text-[11px] text-amber-300">
                        Last auto-payout note: {detail.lastAutoDistributeError}
                      </p>
                    )}
                  </div>
                  {(detail.role === 'owner' || detail.role === 'both') && (
                    <button
                      type="button"
                      disabled={togglingAuto}
                      onClick={() => handleToggleAutoDistribute(detail.id, !detail.autoDistribute)}
                      className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold disabled:opacity-50 ${
                        detail.autoDistribute
                          ? 'border border-gray-700 bg-gray-800 text-gray-200 hover:bg-gray-700'
                          : 'bg-emerald-600 text-white hover:bg-emerald-500'
                      }`}
                    >
                      {togglingAuto
                        ? 'Saving…'
                        : detail.autoDistribute
                          ? 'Turn Off Auto-Distribute'
                          : 'Enable Auto-Distribute'}
                    </button>
                  )}
                </div>

                {/* Custom ERC-20 token check */}
                <form
                  onSubmit={(e) => {
                    e.preventDefault()
                    void loadChainState(detail.id, customToken)
                  }}
                  className="mt-4 flex flex-wrap items-center gap-2"
                >
                  <label htmlFor="custom-token-input" className="sr-only">
                    Check another ERC-20 token address
                  </label>
                  <input
                    id="custom-token-input"
                    type="text"
                    value={customToken}
                    onChange={(e) => setCustomToken(e.target.value)}
                    placeholder="Check another ERC-20 token address (0x…)"
                    className="w-full max-w-md rounded-lg border border-gray-700 bg-gray-950 px-3 py-1.5 font-mono text-xs text-white placeholder-gray-500"
                  />
                  <button
                    type="submit"
                    disabled={loadingChain || !customToken.trim()}
                    className="rounded-lg border border-gray-700 bg-gray-800 px-3 py-1.5 text-xs font-medium text-gray-200 hover:bg-gray-700 disabled:opacity-50"
                  >
                    Check Token
                  </button>
                </form>

                <div className="mt-4 space-y-2.5">
                  {loadingChain && !chainState ? (
                    <div className="rounded-xl border border-gray-800 bg-gray-950/60 p-6 text-center text-xs text-gray-400">
                      Reading live balances from {detail.chainLabel}…
                    </div>
                  ) : (chainState?.balances ?? []).length === 0 ? (
                    <div className="rounded-xl border border-gray-800 bg-gray-950/60 p-6 text-center text-xs text-gray-400">
                      No balance data available yet.
                    </div>
                  ) : (
                    (chainState?.balances ?? []).map((bal) => (
                      <div
                        key={bal.address}
                        className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-gray-800 bg-gray-950/70 p-4"
                      >
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="font-semibold text-white">{bal.symbol}</span>
                            <span className="text-xs text-gray-400">{bal.name}</span>
                          </div>
                          <p className="mt-1 font-mono text-lg font-bold text-emerald-300">
                            {bal.formattedBalance} <span className="text-xs font-normal text-gray-400">{bal.symbol}</span>
                          </p>
                        </div>
                        <button
                          type="button"
                          disabled={!bal.hasBalance || distributingToken === bal.address}
                          onClick={() => handleDistribute(bal)}
                          className="rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:cursor-not-allowed disabled:bg-gray-800 disabled:text-gray-500"
                        >
                          {distributingToken === bal.address
                            ? 'Confirm in Wallet…'
                            : bal.hasBalance
                              ? `Distribute ${bal.symbol}`
                              : 'Nothing Waiting'}
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </section>
            )}

            {/* Recipients Table */}
            <section aria-labelledby="split-recipients-heading" className="rounded-2xl border border-gray-800 bg-gray-900/70 p-6 space-y-4">
              {detail.kind === 'waterfall' && detail.waterfall && (
                <div>
                  <h2 className="text-lg font-semibold text-white">Stage 1 · Paid Back First</h2>
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-indigo-900/70 bg-indigo-950/20 px-4 py-3 text-sm">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        {detail.waterfall.paybackInputLabel && (
                          <span className="font-semibold text-white">{detail.waterfall.paybackInputLabel}</span>
                        )}
                        <code className="break-all font-mono text-xs text-gray-300">
                          {detail.waterfall.paybackRecipient}
                        </code>
                        {detail.waterfall.paybackResolvedSource !== 'address' && (
                          <span className="rounded bg-gray-800 px-1.5 py-0.5 text-[10px] uppercase text-gray-400">
                            {detail.waterfall.paybackResolvedSource}
                          </span>
                        )}
                      </div>
                      <p className="mt-1 text-xs text-gray-400">
                        Receives 100% of incoming {detail.waterfall.paybackTokenSymbol} until threshold is met.
                      </p>
                    </div>
                    <span className="font-mono text-sm font-bold text-indigo-300">
                      First {detail.waterfall.paybackAmountDisplay} {detail.waterfall.paybackTokenSymbol}
                    </span>
                  </div>
                </div>
              )}

              <div>
                <h2 id="split-recipients-heading" className="text-lg font-semibold text-white">
                  {detail.kind === 'waterfall'
                    ? `Stage 2 · Split Recipients After Pay-Back (${detail.recipients.length})`
                    : `Immutable Recipients (${detail.recipients.length})`}
                </h2>
                <div className="mt-3 divide-y divide-gray-800 rounded-xl border border-gray-800 bg-gray-950/60">
                  {detail.recipients.map((r) => (
                    <div key={r.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          {r.inputLabel && <span className="font-semibold text-white">{r.inputLabel}</span>}
                          <code className="break-all font-mono text-xs text-gray-300">{r.address}</code>
                          {r.resolvedSource !== 'address' && (
                            <span className="rounded bg-gray-800 px-1.5 py-0.5 text-[10px] uppercase text-gray-400">
                              {r.resolvedSource}
                            </span>
                          )}
                        </div>
                      </div>
                      <span className="font-mono text-sm font-bold text-cyan-300">{r.percentDisplay}%</span>
                    </div>
                  ))}
                </div>
              </div>
            </section>

            {/* Mutable Studio Split On-Chain Update Controls */}
            {detail.status === 'deployed' && detail.isMutable && (detail.role === 'owner' || detail.role === 'both' || detail.isController) && (
              <MutableSplitEditor
                contract={detail}
                onSynced={(updated) => {
                  setDetail(updated)
                  void loadChainState(updated.id, customToken)
                }}
              />
            )}

            {/* Collaborators & Shared Access (with Beneficiary Wallet Recommendations & Revocable Share Link) */}
            <ContractSharesCard
              contractId={detail.id}
              canManage={Boolean(detail.canManageShares)}
              initialShareLink={detail.shareLink}
              onShareLinkChange={(next) => setDetail((prev) => (prev ? { ...prev, shareLink: next } : prev))}
            />

            {/* On-Chain Incoming & Outgoing History */}
            {detail.status === 'deployed' && (
              <section aria-labelledby="split-history-heading" className="rounded-2xl border border-gray-800 bg-gray-900/70 p-6">
                <h2 id="split-history-heading" className="text-lg font-semibold text-white">
                  Recent On-Chain Activity
                </h2>
                <p className="mt-0.5 text-xs text-gray-400">
                  Incoming ERC-20 transfers{detail.kind === 'waterfall' ? ', waterfall releases,' : ''} and completed
                  distributions read directly from {detail.chainLabel}.
                </p>
                {loadingChain && !chainState ? (
                  <p className="mt-4 text-xs text-gray-400">Loading history…</p>
                ) : (chainState?.history ?? []).length === 0 ? (
                  <p className="mt-4 rounded-xl border border-gray-800 bg-gray-950/50 p-5 text-center text-xs text-gray-400">
                    No recent on-chain transfers or distributions found yet.
                  </p>
                ) : (
                  <ul className="mt-4 space-y-3">
                    {(chainState?.history ?? []).map((ev, idx) => (
                      <li key={`${ev.txHash}-${idx}`} className="rounded-xl border border-gray-800 bg-gray-950/60 p-4 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase ${
                                ev.kind === 'distribution'
                                  ? 'border-emerald-700 bg-emerald-950/70 text-emerald-300'
                                  : ev.kind === 'waterfall'
                                    ? 'border-indigo-700 bg-indigo-950/70 text-indigo-200'
                                    : ev.kind === 'recovery'
                                      ? 'border-amber-700 bg-amber-950/70 text-amber-200'
                                      : 'border-blue-700 bg-blue-950/70 text-blue-300'
                              }`}
                            >
                              {ev.kind === 'distribution'
                                ? 'Split Distributed'
                                : ev.kind === 'waterfall'
                                  ? 'Waterfall Paid'
                                  : ev.kind === 'recovery'
                                    ? 'Forwarded to Split'
                                    : 'Received'}
                            </span>
                            <span className="font-mono text-sm font-bold text-white">
                              {ev.formattedAmount} {ev.tokenSymbol}
                            </span>
                            {ev.fromAddress && (
                              <span className="text-gray-400">from {shortAddr(ev.fromAddress)}</span>
                            )}
                          </div>
                          <div className="flex items-center gap-3 text-gray-400">
                            {ev.timestamp && <span>{new Date(ev.timestamp).toLocaleString()}</span>}
                            <a
                              href={`${config?.chains.find((c) => c.id === detail.chain)?.explorerUrl ?? 'https://polygonscan.com'}/tx/${ev.txHash}`}
                              target="_blank"
                              rel="noreferrer"
                              className="text-blue-300 underline underline-offset-2 hover:text-white"
                            >
                              Tx {shortAddr(ev.txHash)}
                            </a>
                          </div>
                        </div>
                        {ev.payouts && ev.payouts.length > 0 && (
                          <div className="mt-2.5 grid gap-1.5 border-t border-gray-800/80 pt-2.5 sm:grid-cols-2">
                            {ev.payouts.map((p) => (
                              <div key={p.address} className="flex items-center justify-between text-[11px] text-gray-400">
                                <span className="truncate">
                                  {p.inputLabel || shortAddr(p.address)} ({(p.percentBps / 100).toFixed(2)}%)
                                </span>
                                <span className="font-mono text-emerald-300">
                                  +{p.formattedAmount} {ev.tokenSymbol}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )}
          </>
        )}
      </div>
    )
  }

  // ── Vault Detail View (opened from Your Vaults list) ────────────────────
  if (selectedVaultId) {
    return (
      <div className="mx-auto max-w-5xl">
        <CreatorVaultsWorkspace
          config={config}
          availableSplits={list?.created ?? []}
          initialVaultId={selectedVaultId}
          hideList
          onBack={() => {
            setSelectedVaultId(null)
            void loadOverview()
          }}
          onVaultsChanged={() => void loadOverview()}
        />
      </div>
    )
  }

  // ── Create Split Wizard ──────────────────────────────────────────────────
  if (wizardOpen) {
    const sumOk = totalBps === 10_000
    return (
      <div className="mx-auto max-w-4xl space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Breadcrumbs
            className="mb-0"
            crumbs={[
              'Workspace',
              {
                label: 'Contracts',
                onClick: () => {
                  setWizardOpen(false)
                  closeNewContractPicker()
                  setError(null)
                },
              },
              ...(creatorOpen
                ? [
                    {
                      label: 'New Contract',
                      onClick: () => {
                        setWizardOpen(false)
                        setError(null)
                      },
                    },
                  ]
                : []),
              wizardKind === 'waterfall' ? 'New Waterfall' : 'New Split',
            ]}
          />
          <span className="font-mono text-xs text-gray-400">
            Step{' '}
            {wizardStep === 'edit'
              ? `1 of 2 · Configure ${wizardKind === 'waterfall' ? 'Waterfall' : 'Split'}`
              : '2 of 2 · Immutable Review & Deploy'}
          </span>
        </div>

        {error && (
          <p role="alert" className="rounded-xl border border-red-800 bg-red-950/50 p-3.5 text-sm text-red-200">
            {error}
          </p>
        )}

        {wizardStep === 'edit' ? (
          <form onSubmit={handleProceedToReview} className="space-y-6 rounded-2xl border border-gray-800 bg-gray-900/70 p-6">
            <div>
              <h1 className="text-2xl font-bold text-white">
                {wizardKind === 'waterfall'
                  ? 'Create a Pay-Back-Then-Split Waterfall Contract'
                  : 'Create a Revenue Split Contract'}
              </h1>
              <p className="mt-1 text-sm text-gray-400">
                {wizardKind === 'waterfall' ? (
                  <>
                    Deploy an immutable 0xSplits <strong>Waterfall + PushSplit</strong> pair that pays one recipient back
                    up to a fixed amount first, then splits every dollar after that automatically. Virvi takes{' '}
                    <strong>0%</strong> of incoming funds.
                  </>
                ) : (
                  <>
                    Deploy an immutable 0xSplits v2.2 contract with one shared address that pays every recipient their
                    exact percentage automatically. Virvi takes <strong>0%</strong> of incoming funds.
                  </>
                )}
              </p>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="split-name" className="block text-xs font-semibold uppercase tracking-wide text-gray-300">
                  {wizardKind === 'waterfall' ? 'Contract Name' : 'Split Name'}
                </label>
                <input
                  id="split-name"
                  type="text"
                  required
                  maxLength={120}
                  value={draftName}
                  onChange={(e) => setDraftName(e.target.value)}
                  placeholder={
                    wizardKind === 'waterfall'
                      ? 'e.g. Sponsored Cyber Jacket Waterfall'
                      : 'e.g. Cyber Jacket Collab Split'
                  }
                  className="mt-1.5 w-full rounded-lg border border-gray-700 bg-gray-950 px-3.5 py-2 text-sm text-white placeholder-gray-500"
                />
              </div>
              <div>
                <label htmlFor="split-chain" className="block text-xs font-semibold uppercase tracking-wide text-gray-300">
                  Network
                </label>
                <select
                  id="split-chain"
                  value={draftChain}
                  onChange={(e) => setDraftChain(e.target.value as SplitChain)}
                  className="mt-1.5 w-full rounded-lg border border-gray-700 bg-gray-950 px-3.5 py-2 text-sm text-white"
                >
                  {(config?.chains ?? []).map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.label} — {formatUsd(c.quote.amountCents)}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label htmlFor="split-desc" className="block text-xs font-semibold uppercase tracking-wide text-gray-300">
                Description (optional)
              </label>
              <input
                id="split-desc"
                type="text"
                maxLength={400}
                value={draftDescription}
                onChange={(e) => setDraftDescription(e.target.value)}
                placeholder={
                  wizardKind === 'waterfall'
                    ? 'Recoup wearable publishing/production costs first, then split profits'
                    : 'Wearable beneficiary, event tip jar, or collab revenue share'
                }
                className="mt-1.5 w-full rounded-lg border border-gray-700 bg-gray-950 px-3.5 py-2 text-sm text-white placeholder-gray-500"
              />
            </div>

            {/* Stage 1: Pay-Back First (Multi-Tranche Waterfall) */}
            {wizardKind === 'waterfall' && (
              <div className="space-y-4 rounded-xl border border-indigo-900/70 bg-indigo-950/20 p-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-semibold text-white">
                      Stage 1 · Sequential Pay-Back Tranches ({tranches.length} / 10)
                    </h2>
                    <p className="mt-0.5 text-xs text-gray-400">
                      Tranche #1 is paid in full first, then Tranche #2, and so on — before remaining funds flow to the
                      residual split below. Other tokens skip straight to the split.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={tranches.length >= 10}
                    onClick={() => setTranches((prev) => [...prev, makeTranche()])}
                    className="inline-flex items-center gap-1 rounded-lg border border-indigo-700 bg-indigo-950/70 px-3 py-1.5 text-xs font-semibold text-indigo-200 hover:bg-indigo-900/60 disabled:opacity-40"
                  >
                    <PlusIcon size={13} /> Add Tranche
                  </button>
                </div>

                <div>
                  <label htmlFor="payback-token" className="block text-xs font-semibold uppercase tracking-wide text-gray-300">
                    Pay-Back Token ({selectedChainCfg?.shortLabel ?? 'Polygon'})
                  </label>
                  <select
                    id="payback-token"
                    value={paybackToken}
                    onChange={(e) => setPaybackToken(e.target.value)}
                    className="mt-1.5 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-sm text-white"
                  >
                    {(selectedChainCfg?.tokens ?? []).map((t) => (
                      <option key={t.symbol} value={t.symbol}>
                        {t.symbol} — {t.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-3">
                  {tranches.map((tr, idx) => (
                    <div
                      key={tr.key}
                      className="rounded-xl border border-indigo-900/50 bg-gray-950/70 p-3.5 space-y-2.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-indigo-200">
                          Tranche #{idx + 1} {idx === 0 ? '(Paid First)' : `(Paid After Tranche #${idx})`}
                        </span>
                        {tranches.length > 1 && (
                          <button
                            type="button"
                            onClick={() => setTranches((prev) => prev.filter((item) => item.key !== tr.key))}
                            className="text-[11px] text-gray-400 hover:text-red-300"
                          >
                            Remove
                          </button>
                        )}
                      </div>
                      <div className="grid gap-2.5 sm:grid-cols-[1fr,160px]">
                        <div>
                          <div className="flex gap-2">
                            <input
                              type="text"
                              value={tr.rawInput}
                              onChange={(e) => {
                                const v = e.target.value
                                setTranches((prev) =>
                                  prev.map((item) =>
                                    item.key === tr.key
                                      ? { ...item, rawInput: v, address: '', inputLabel: '', error: null }
                                      : item,
                                  ),
                                )
                              }}
                              onBlur={() => {
                                if (tr.rawInput.trim() && !tr.address) void resolveTrancheRow(tr.key)
                              }}
                              placeholder="0x… or sponsor.dcl.eth or sponsor.eth"
                              aria-label={`Tranche ${idx + 1} recipient`}
                              className="w-full rounded-lg border border-gray-700 bg-gray-900 px-3 py-2 text-xs text-white placeholder-gray-500"
                            />
                            <button
                              type="button"
                              disabled={tr.resolving || !tr.rawInput.trim()}
                              onClick={() => void resolveTrancheRow(tr.key)}
                              className="shrink-0 rounded-lg border border-gray-700 bg-gray-800 px-3 py-2 text-xs font-medium text-gray-200 hover:bg-gray-700 disabled:opacity-40"
                            >
                              {tr.resolving ? '…' : 'Resolve'}
                            </button>
                          </div>
                          {tr.address && (
                            <p className="mt-1.5 font-mono text-[11px] text-emerald-300">
                              ✓ Resolved: {tr.address}
                              {tr.inputLabel ? ` (${tr.inputLabel})` : ''}
                            </p>
                          )}
                          {tr.error && <p className="mt-1 text-[11px] text-red-300">{tr.error}</p>}
                        </div>
                        <div>
                          <input
                            type="text"
                            inputMode="decimal"
                            required={wizardKind === 'waterfall'}
                            value={tr.amount}
                            onChange={(e) => {
                              const v = e.target.value
                              setTranches((prev) =>
                                prev.map((item) => (item.key === tr.key ? { ...item, amount: v } : item)),
                              )
                            }}
                            placeholder={`Amount (${paybackToken})`}
                            aria-label={`Tranche ${idx + 1} amount in ${paybackToken}`}
                            className="w-full rounded-lg border border-gray-700 bg-gray-900 px-3 py-2 font-mono text-xs text-white placeholder-gray-500"
                          />
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Mutability Mode: Immutable Forever vs Mutable Studio Split (Safe Multisig / Controller) */}
            <div className="space-y-3 rounded-xl border border-gray-800 bg-gray-950/60 p-4">
              <div>
                <h2 className="text-sm font-semibold text-white">Contract Control &amp; Mutability</h2>
                <p className="mt-0.5 text-xs text-gray-400">
                  Choose whether split percentages are locked forever on-chain or editable by a designated Safe multisig / controller wallet.
                </p>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={() => setDraftIsMutable(false)}
                  className={`rounded-xl border p-3.5 text-left transition ${
                    !draftIsMutable
                      ? 'border-emerald-600 bg-emerald-950/30 text-white'
                      : 'border-gray-800 bg-gray-900/50 text-gray-300 hover:border-gray-700'
                  }`}
                >
                  <p className="text-xs font-semibold text-emerald-300">Immutable · Locked Forever (Recommended)</p>
                  <p className="mt-1 text-[11px] text-gray-400">
                    Deploys with <code className="font-mono">owner = 0x0</code>. Zero admin keys — nobody can ever alter percentages.
                  </p>
                </button>
                <button
                  type="button"
                  onClick={() => setDraftIsMutable(true)}
                  className={`rounded-xl border p-3.5 text-left transition ${
                    draftIsMutable
                      ? 'border-amber-600 bg-amber-950/30 text-white'
                      : 'border-gray-800 bg-gray-900/50 text-gray-300 hover:border-gray-700'
                  }`}
                >
                  <p className="text-xs font-semibold text-amber-300">Mutable · Studio / Safe Multisig Split</p>
                  <p className="mt-1 text-[11px] text-gray-400">
                    Ideal for ongoing collectives or venues with rotating DJs/builders. Clearly badged as Mutable for all recipients.
                  </p>
                </button>
              </div>
              {draftIsMutable && (
                <div className="pt-1">
                  <label htmlFor="split-controller-input" className="block text-xs font-semibold uppercase tracking-wide text-amber-200">
                    Controller Wallet or Safe Multisig Address
                  </label>
                  <div className="mt-1.5 flex gap-2">
                    <input
                      id="split-controller-input"
                      type="text"
                      value={controllerRawInput}
                      onChange={(e) => {
                        setControllerRawInput(e.target.value)
                        setControllerAddress('')
                        setControllerInputLabel('')
                        setControllerError(null)
                      }}
                      onBlur={() => {
                        if (controllerRawInput.trim() && !controllerAddress) void resolveController()
                      }}
                      placeholder="0x… (Safe multisig recommended) or studio.eth"
                      className="w-full rounded-lg border border-amber-800/70 bg-gray-900 px-3 py-2 text-xs text-white placeholder-gray-500"
                    />
                    <button
                      type="button"
                      disabled={controllerResolving || !controllerRawInput.trim()}
                      onClick={() => void resolveController()}
                      className="shrink-0 rounded-lg border border-amber-700 bg-amber-950/60 px-3 py-2 text-xs font-medium text-amber-200 hover:bg-amber-900/60 disabled:opacity-40"
                    >
                      {controllerResolving ? '…' : 'Resolve'}
                    </button>
                  </div>
                  {controllerAddress && (
                    <p className="mt-1.5 font-mono text-[11px] text-emerald-300">
                      ✓ Controller resolved: {controllerAddress}
                    </p>
                  )}
                  {controllerError && <p className="mt-1 text-[11px] text-red-300">{controllerError}</p>}
                </div>
              )}
            </div>

            {/* Recipients Editor */}
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-white">
                    {wizardKind === 'waterfall'
                      ? `Stage 2 · Split Proceeds Afterwards (${rows.length} / 50)`
                      : `Recipients (${rows.length} / 50)`}
                  </h2>
                  <p className="text-xs text-gray-400">
                    Enter a <code className="text-gray-300">0x</code> address, Decentraland name (<code className="text-gray-300">name.dcl.eth</code>), or ENS name (<code className="text-gray-300">name.eth</code>).
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={splitEvenly}
                    className="rounded-lg border border-gray-700 bg-gray-800 px-3 py-1.5 text-xs font-medium text-gray-200 hover:bg-gray-700"
                  >
                    Split Evenly
                  </button>
                  <button
                    type="button"
                    disabled={rows.length >= 50}
                    onClick={() => setRows((prev) => [...prev, makeRow('')])}
                    className="inline-flex items-center gap-1 rounded-lg border border-blue-800 bg-blue-950/60 px-3 py-1.5 text-xs font-semibold text-blue-200 hover:bg-blue-900/60 disabled:opacity-40"
                  >
                    <PlusIcon size={14} /> Add Recipient
                  </button>
                </div>
              </div>

              <div className="space-y-2.5">
                {rows.map((r, idx) => (
                  <div key={r.key} className="rounded-xl border border-gray-800 bg-gray-950/70 p-3.5">
                    <div className="grid gap-2.5 sm:grid-cols-[1fr,130px,auto]">
                      <div>
                        <label htmlFor={`rec-input-${r.key}`} className="sr-only">
                          Recipient {idx + 1} wallet, Decentraland name, or ENS name
                        </label>
                        <div className="flex gap-2">
                          <input
                            id={`rec-input-${r.key}`}
                            type="text"
                            value={r.rawInput}
                            onChange={(e) => {
                              const val = e.target.value
                              setRows((prev) =>
                                prev.map((x) =>
                                  x.key === r.key
                                    ? { ...x, rawInput: val, address: '', inputLabel: '', error: null }
                                    : x,
                                ),
                              )
                            }}
                            onBlur={() => {
                              if (r.rawInput.trim() && !r.address) void resolveRow(r.key)
                            }}
                            placeholder="0x… or alice.dcl.eth or alice.eth"
                            className="w-full rounded-lg border border-gray-700 bg-gray-900 px-3 py-2 text-xs text-white placeholder-gray-500"
                          />
                          <button
                            type="button"
                            disabled={r.resolving || !r.rawInput.trim()}
                            onClick={() => void resolveRow(r.key)}
                            className="shrink-0 rounded-lg border border-gray-700 bg-gray-800 px-3 py-2 text-xs font-medium text-gray-200 hover:bg-gray-700 disabled:opacity-40"
                          >
                            {r.resolving ? '…' : 'Resolve'}
                          </button>
                        </div>
                      </div>

                      <div>
                        <label htmlFor={`rec-pct-${r.key}`} className="sr-only">
                          Recipient {idx + 1} percentage share
                        </label>
                        <div className="relative">
                          <input
                            id={`rec-pct-${r.key}`}
                            type="text"
                            inputMode="decimal"
                            value={r.percent}
                            onChange={(e) => {
                              const val = e.target.value
                              setRows((prev) => prev.map((x) => (x.key === r.key ? { ...x, percent: val } : x)))
                            }}
                            placeholder="50.00"
                            className="w-full rounded-lg border border-gray-700 bg-gray-900 py-2 pl-3 pr-7 font-mono text-xs text-white placeholder-gray-500"
                          />
                          <span className="pointer-events-none absolute right-2.5 top-2 text-xs text-gray-400">%</span>
                        </div>
                      </div>

                      <button
                        type="button"
                        disabled={rows.length <= 2}
                        aria-label={`Remove recipient ${idx + 1}`}
                        onClick={() => setRows((prev) => prev.filter((x) => x.key !== r.key))}
                        className="rounded-lg border border-gray-800 bg-gray-900 px-2.5 py-2 text-gray-400 hover:text-red-300 disabled:opacity-30"
                      >
                        <TrashIcon size={15} />
                      </button>
                    </div>

                    {r.address && (
                      <p className="mt-2 flex flex-wrap items-center gap-2 font-mono text-[11px] text-emerald-300">
                        <span>✓ Resolved: {r.address}</span>
                        {r.inputLabel && <span className="text-gray-400">({r.inputLabel})</span>}
                      </p>
                    )}
                    {r.error && <p className="mt-1.5 text-[11px] text-red-300">{r.error}</p>}
                  </div>
                ))}
              </div>

              <div className="flex flex-wrap items-center justify-between rounded-xl border border-gray-800 bg-gray-950/70 px-4 py-3 text-sm">
                <span className="text-gray-300">Total Allocation (must equal exactly 100.00%)</span>
                <span className={`font-mono font-bold ${sumOk ? 'text-emerald-300' : 'text-amber-300'}`}>
                  {(totalBps / 100).toFixed(2)}%
                </span>
              </div>

              <label className="flex items-start gap-2.5 rounded-xl border border-gray-800 bg-gray-950/60 px-4 py-3 text-xs text-gray-200">
                <input
                  id="draft-auto-distribute"
                  type="checkbox"
                  checked={draftAutoDistribute}
                  onChange={(e) => setDraftAutoDistribute(e.target.checked)}
                  className="mt-0.5 rounded border-gray-600 bg-gray-900"
                />
                <span>
                  <strong className="text-white">Auto-distribute funds as soon as money hits this contract</strong>
                  <span className="mt-0.5 block text-gray-400">
                    Virvi automatically triggers permissionless payouts once waiting balances clear the dust floor (1 MANA, $1 USDC, 1 POL, or 0.0005 ETH) and notifies beneficiaries. You can toggle this anytime after deploy.
                  </span>
                </span>
              </label>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
              <p className="text-xs text-gray-400">
                Deploy cost on {selectedChainCfg?.label ?? 'Polygon'}:{' '}
                <strong className="text-white">{formatUsd(selectedChainCfg?.quote.amountCents ?? 900)}</strong> · 0% Virvi cut
              </p>
              <button
                type="submit"
                disabled={busyAction || !sumOk}
                className="rounded-lg bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
              >
                {busyAction
                  ? 'Validating…'
                  : wizardKind === 'waterfall'
                    ? 'Review & Confirm Waterfall →'
                    : 'Review & Confirm Split →'}
              </button>
            </div>
          </form>
        ) : (
          createdDraft && (
            <section className="space-y-6 rounded-2xl border border-gray-800 bg-gray-900/70 p-6">
              <div>
                <h1 className="text-2xl font-bold text-white">
                  {createdDraft.kind === 'waterfall'
                    ? 'Review Immutable Pay-Back-Then-Split Waterfall'
                    : 'Review Immutable Split Contract'}
                </h1>
                <p className="mt-1 text-sm text-gray-400">
                  Double-check every wallet address
                  {createdDraft.kind === 'waterfall' ? ', the pay-back amount and token,' : ''} and percentage before
                  deploying on <strong className="text-white">{createdDraft.chainLabel}</strong>.
                </p>
              </div>

              <div className="rounded-xl border border-amber-700/80 bg-amber-950/30 p-4 text-xs leading-relaxed text-amber-100">
                <p className="font-bold text-amber-300">
                  {createdDraft.kind === 'waterfall'
                    ? 'Permanent Warning: Pay-Back Terms & Split Percentages Can Never Be Changed'
                    : 'Permanent Warning: Recipients & Percentages Can Never Be Changed'}
                </p>
                <p className="mt-1">
                  {createdDraft.kind === 'waterfall' && createdDraft.waterfall ? (
                    <>
                      This deploys an immutable <strong>0xSplits WaterfallModule</strong> (factory{' '}
                      <code className="text-amber-200">{createdDraft.waterfall.factoryAddress}</code>) paired with an
                      immutable <strong>0xSplits v2.2 PushSplit</strong> (factory{' '}
                      <code className="text-amber-200">{createdDraft.factoryAddress}</code>,{' '}
                      <code className="text-amber-200">owner = 0x0000…0000</code>). Neither you nor Virvi can edit,
                      pause, or redirect payouts after deployment.
                    </>
                  ) : (
                    <>
                      This deploys an immutable <strong>0xSplits v2.2 PushSplit</strong> via factory{' '}
                      <code className="text-amber-200">{createdDraft.factoryAddress}</code> with{' '}
                      <code className="text-amber-200">owner = 0x0000…0000</code>. Neither you nor Virvi can edit,
                      pause, or redirect payouts after deployment.
                    </>
                  )}
                </p>
              </div>

              {createdDraft.kind === 'waterfall' && createdDraft.waterfall && (
                <div className="rounded-xl border border-indigo-900/70 bg-indigo-950/20 p-4 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold uppercase tracking-wide text-indigo-300">
                      Stage 1 · Paid Back First
                    </span>
                    <span className="font-mono text-sm font-bold text-indigo-200">
                      {createdDraft.waterfall.paybackAmountDisplay} {createdDraft.waterfall.paybackTokenSymbol}
                    </span>
                  </div>
                  <div className="text-xs text-gray-300">
                    {createdDraft.waterfall.paybackInputLabel && (
                      <span className="mr-2 font-semibold text-white">{createdDraft.waterfall.paybackInputLabel}</span>
                    )}
                    <code className="break-all font-mono text-gray-300">{createdDraft.waterfall.paybackRecipient}</code>
                  </div>
                  <p className="text-[11px] text-gray-400">
                    Any payment in a token other than {createdDraft.waterfall.paybackTokenSymbol} skips pay-back and
                    routes straight to the split below.
                  </p>
                </div>
              )}

              <div>
                {createdDraft.kind === 'waterfall' && (
                  <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-gray-400">
                    Stage 2 · Split Proceeds After Pay-Back
                  </p>
                )}
                <div className="divide-y divide-gray-800 rounded-xl border border-gray-800 bg-gray-950/60">
                  {createdDraft.recipients.map((r) => (
                    <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-xs">
                      <div>
                        {r.inputLabel && <span className="mr-2 font-semibold text-white">{r.inputLabel}</span>}
                        <code className="font-mono text-gray-300">{r.address}</code>
                      </div>
                      <span className="font-mono text-sm font-bold text-cyan-300">{r.percentDisplay}%</span>
                    </div>
                  ))}
                </div>
              </div>

              <dl className="grid gap-3 sm:grid-cols-3">
                <div className="rounded-xl border border-gray-800 bg-gray-950/70 p-3.5">
                  <dt className="text-[11px] uppercase text-gray-400">Network</dt>
                  <dd className="mt-1 text-sm font-semibold text-white">{createdDraft.chainLabel}</dd>
                </div>
                <div className="rounded-xl border border-gray-800 bg-gray-950/70 p-3.5">
                  <dt className="text-[11px] uppercase text-gray-400">Setup + Deploy Cost</dt>
                  <dd className="mt-1 font-mono text-sm font-bold text-white">
                    {formatUsd(createdDraft.quote.amountCents)}
                  </dd>
                </div>
                <div className="rounded-xl border border-gray-800 bg-gray-950/70 p-3.5">
                  <dt className="text-[11px] uppercase text-gray-400">Virvi Cut of Revenue</dt>
                  <dd className="mt-1 font-mono text-sm font-bold text-emerald-300">0.00%</dd>
                </div>
              </dl>

              <label className="flex items-start gap-2.5 rounded-xl border border-gray-800 bg-gray-950/60 p-3.5 text-xs text-gray-200">
                <input
                  type="checkbox"
                  checked={confirmImmutable}
                  onChange={(e) => setConfirmImmutable(e.target.checked)}
                  className="mt-0.5 rounded border-gray-600 bg-gray-900"
                />
                <span>
                  I verified every recipient&apos;s resolved 0x wallet address and percentage, and I understand that{' '}
                  <strong>they can never be changed after deployment</strong>.
                </span>
              </label>

              <div className="flex flex-wrap items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setWizardStep('edit')
                    setCreatedDraft(null)
                  }}
                  className="rounded-lg border border-gray-700 bg-gray-800 px-4 py-2 text-xs font-medium text-gray-200 hover:bg-gray-700"
                >
                  ← Edit Recipients
                </button>
                <div className="flex flex-wrap gap-2">
                  {createdDraft.quote.isTestnet ? (
                    <button
                      type="button"
                      disabled={busyAction || !confirmImmutable || !config?.deployerReady}
                      onClick={() => handleDeploy(createdDraft, 'credit')}
                      className="rounded-lg bg-blue-600 px-5 py-2.5 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
                    >
                      {busyAction ? 'Deploying on Base Sepolia…' : 'Deploy Free Testnet Split'}
                    </button>
                  ) : (
                    <>
                      {config?.isAdmin && (
                        <button
                          type="button"
                          disabled={busyAction || !confirmImmutable || !config?.deployerReady}
                          onClick={() => handleDeploy(createdDraft, 'admin')}
                          className="rounded-lg bg-emerald-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                        >
                          {busyAction ? 'Deploying…' : `Deploy Free on ${createdDraft.chainLabel} (Admin)`}
                        </button>
                      )}
                      {(config?.creditCents ?? 0) > 0 && (
                        <button
                          type="button"
                          disabled={
                            busyAction ||
                            !confirmImmutable ||
                            !config?.deployerReady ||
                            (config?.creditCents ?? 0) < createdDraft.quote.amountCents
                          }
                          onClick={() => handleDeploy(createdDraft, 'credit')}
                          className="rounded-lg bg-blue-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
                        >
                          {busyAction
                            ? 'Deploying…'
                            : `Use Account Credit ($${((config?.creditCents ?? 0) / 100).toFixed(2)} avail)`}
                        </button>
                      )}
                      {config?.cardCheckoutEnabled && (
                        <button
                          type="button"
                          disabled={busyAction || !confirmImmutable || !config?.deployerReady}
                          onClick={() => handleDeploy(createdDraft, 'card')}
                          className={`rounded-lg px-4 py-2.5 text-xs font-semibold disabled:opacity-50 ${
                            config?.isAdmin
                              ? 'border border-blue-700 bg-blue-950/60 text-blue-100 hover:bg-blue-900/60'
                              : 'bg-blue-600 text-white hover:bg-blue-500'
                          }`}
                        >
                          Pay {formatUsd(createdDraft.quote.amountCents)} by Card (Stripe)
                        </button>
                      )}
                    </>
                  )}
                </div>
              </div>
              {!config?.deployerReady && (
                <p className="text-xs text-amber-300">
                  On-chain deployment wallet is not configured on this server yet. Your draft is saved and ready once enabled.
                </p>
              )}
            </section>
          )
        )}
      </div>
    )
  }

  // ── Contracts Hub Overview (/contracts/) ─────────────────────────────────
  const renderContractCard = (
    c: SplitContractSummary,
    roles: { isCreator?: boolean; isRecipient?: boolean; isShared?: boolean } = {},
  ) => {
    const displayAddr = c.primaryAddress ?? c.contractAddress
    return (
      <div
        key={c.id}
        className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-gray-800 bg-gray-900/60 p-4"
      >
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Link href={`/contracts?id=${c.id}`} className="font-semibold text-white hover:text-blue-300">
              {c.name}
            </Link>
            <span className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${statusBadgeClasses(c.status)}`}>
              {statusLabel(c.status)}
            </span>
            <span
              className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${
                c.kind === 'waterfall'
                  ? 'border-indigo-700/80 bg-indigo-950/70 text-indigo-200'
                  : 'border-blue-800/80 bg-blue-950/60 text-blue-200'
              }`}
            >
              {c.kind === 'waterfall' ? 'Waterfall' : 'Split'}
            </span>
            <span className="rounded-full border border-gray-700 bg-gray-800 px-2 py-0.5 text-[10px] text-gray-300">
              {c.chainLabel}
            </span>
            {roles.isCreator && (
              <span className="rounded-full border border-cyan-800/80 bg-cyan-950/60 px-2 py-0.5 text-[10px] font-medium text-cyan-200">
                Creator
              </span>
            )}
            {c.isPaybackRecipient && (
              <span className="rounded-full border border-amber-700/80 bg-amber-950/60 px-2 py-0.5 text-[10px] font-semibold text-amber-200">
                Pay-Back Recipient
              </span>
            )}
            {c.mySharePercent && (
              <span className="rounded-full border border-purple-700/80 bg-purple-950/60 px-2 py-0.5 font-mono text-[10px] font-semibold text-purple-200">
                Your Share: {c.mySharePercent}%
              </span>
            )}
            {c.shareRole && (
              <span className="rounded-full border border-emerald-700/80 bg-emerald-950/60 px-2 py-0.5 text-[10px] font-semibold text-emerald-200">
                {c.shareRole === 'distributor' ? 'Shared · Distribute' : 'Shared · View'}
              </span>
            )}
            {c.isMutable && (
              <span className="rounded-full border border-amber-700/80 bg-amber-950/60 px-2 py-0.5 text-[10px] font-semibold text-amber-200">
                Mutable Studio Split
              </span>
            )}
            {c.autoDistribute && (
              <span className="rounded-full border border-teal-700/80 bg-teal-950/60 px-2 py-0.5 text-[10px] font-semibold text-teal-200">
                Auto-Distribute
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-3 text-xs text-gray-400">
            {c.kind === 'waterfall' && c.waterfall && (
              <span className="text-indigo-200">
                Pay back {c.waterfall.paybackAmountDisplay} {c.waterfall.paybackTokenSymbol} first →
              </span>
            )}
            <span>{c.recipientsCount} split recipients</span>
            {displayAddr ? (
              <code className="font-mono text-cyan-300">{displayAddr}</code>
            ) : (
              <span>Not deployed yet</span>
            )}
          </div>
        </div>
        <div className="flex items-center gap-2">
          {displayAddr && (
            <button
              type="button"
              onClick={() => copyText(displayAddr, c.id)}
              className="inline-flex items-center gap-1 rounded-lg border border-gray-700 bg-gray-800 px-2.5 py-1.5 text-xs text-gray-200 hover:bg-gray-700"
            >
              {copiedKey === c.id ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
              {copiedKey === c.id ? 'Copied' : 'Copy'}
            </button>
          )}
          <Link
            href={`/contracts?id=${c.id}`}
            className="rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-500"
          >
            Open
          </Link>
        </div>
      </div>
    )
  }

  // ── New Contract Picker (opened via "+ New Contract") ───────────────────
  if (creatorOpen) {
    return (
      <div className="mx-auto max-w-5xl space-y-6">
        <PageHeader
          crumbs={[
            'Workspace',
            { label: 'Contracts', onClick: closeNewContractPicker },
            'New Contract',
          ]}
          title={
            activeTab === 'sponsorships'
              ? 'Project Sponsorships'
              : activeTab === 'vaults'
                ? 'New Vault, Prize Pool or Escrow'
                : 'New Smart Contract'
          }
          subtitle={
            activeTab === 'sponsorships'
              ? 'Apply for Virvi or community sponsorship to fund wearable, emote, scene, and event creation — with proceeds routed transparently on-chain.'
              : activeTab === 'vaults'
                ? 'Deploy non-custodial Vesting/Retainers, Auto-Swap USDC Receivers, Pre-Funded Event Prize Pools, and Milestone Escrows with $0 Virvi fee.'
                : 'Choose a contract type to deploy on Polygon or Base without managing gas or writing Solidity.'
          }
        />

        {/* Tabbed Switcher: Splits & Waterfalls | Vaults & Escrows | Sponsorships */}
        <div
          className="inline-flex rounded-md border border-gray-800 p-0.5 text-sm"
          role="tablist"
          aria-label="Contract categories"
          onKeyDown={rovingKeys}
        >
          {(
            [
              { key: 'contracts', label: 'Splits & Waterfalls' },
              { key: 'vaults', label: 'Vaults & Escrows' },
              { key: 'sponsorships', label: 'Sponsorships' },
            ] as const
          ).map((t, i) => (
            <button
              key={t.key}
              id={`contracts-tab-${t.key}`}
              type="button"
              role="tab"
              aria-selected={activeTab === t.key}
              tabIndex={rovingTabIndex(activeTab === t.key, i, true)}
              onClick={() => switchTab(t.key)}
              className={`rounded px-3.5 py-1.5 transition-colors ${
                activeTab === t.key ? 'bg-white/[0.08] text-white' : 'text-gray-400 hover:text-white'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {activeTab === 'sponsorships' ? (
          <SponsorshipsWorkspace availableContracts={list?.created ?? []} />
        ) : activeTab === 'vaults' ? (
          <CreatorVaultsWorkspace
            config={config}
            availableSplits={list?.created ?? []}
            initialCreateKind={initialVaultKind}
            hideList
            onBack={() => {
              closeNewContractPicker()
              void loadOverview()
            }}
            onVaultsChanged={() => void loadOverview()}
          />
        ) : (
          <section aria-labelledby="templates-heading">
            <h2 id="templates-heading" className="text-sm font-semibold uppercase tracking-wide text-gray-400">
              Contract Templates
            </h2>
            <div className="mt-3 grid gap-4 md:grid-cols-2 lg:grid-cols-4">
              <div className="flex flex-col justify-between rounded-2xl border border-blue-900/70 bg-gray-900/70 p-5">
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-cyan-800 bg-cyan-950/60 text-cyan-300">
                      <ContractsIcon size={18} />
                    </span>
                    <span className="rounded-full border border-emerald-800 bg-emerald-950/70 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-emerald-300">
                      {formatUsd(config?.chains.find((c) => !c.testnet)?.quote.amountCents ?? 900)} · 0% Cut
                    </span>
                  </div>
                  <h3 className="mt-3 text-base font-semibold text-white">Immutable Beneficiary Split</h3>
                  <p className="mt-1.5 text-xs leading-relaxed text-gray-400">
                    One locked-forever address on Polygon or Base that splits wearable sales, tips, or collab revenue across 2–50
                    wallets via audited 0xSplits v2.2.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => openWizard('split', { mutable: false })}
                  className="mt-4 w-full rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-500"
                >
                  Create Immutable Split →
                </button>
              </div>

              <div className="flex flex-col justify-between rounded-2xl border border-amber-900/70 bg-gray-900/70 p-5">
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-amber-800 bg-amber-950/60 text-amber-300">
                      <ContractsIcon size={18} />
                    </span>
                    <span className="rounded-full border border-amber-800 bg-amber-950/70 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-amber-300">
                      Safe / Controller
                    </span>
                  </div>
                  <h3 className="mt-3 text-base font-semibold text-white">Mutable Studio Split</h3>
                  <p className="mt-1.5 text-xs leading-relaxed text-gray-400">
                    Editable revenue share for collectives, venues, or studios with rotating DJs &amp; builders — controlled by a Safe multisig or designated controller wallet.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => openWizard('split', { mutable: true })}
                  className="mt-4 w-full rounded-lg bg-amber-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-amber-500"
                >
                  Create Studio Split →
                </button>
              </div>

              <div className="flex flex-col justify-between rounded-2xl border border-indigo-900/70 bg-gray-900/70 p-5">
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-indigo-800 bg-indigo-950/60 text-indigo-300">
                      <ShieldIcon size={18} />
                    </span>
                    <span className="rounded-full border border-emerald-800 bg-emerald-950/70 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-emerald-300">
                      1–10 Tranches
                    </span>
                  </div>
                  <h3 className="mt-3 text-base font-semibold text-white">Multi-Tranche Waterfall</h3>
                  <p className="mt-1.5 text-xs leading-relaxed text-gray-400">
                    Repay 1 to 10 upfront costs in order (sponsor → builder → promoter) in MANA, POL, ETH, or USDC — then
                    automatically split all residual profits.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => openWizard('waterfall')}
                  className="mt-4 w-full rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-500"
                >
                  Create Waterfall →
                </button>
              </div>

              <div className="flex flex-col justify-between rounded-2xl border border-gray-800 bg-gray-900/50 p-5">
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-purple-800 bg-purple-950/60 text-purple-300">
                      <MedalIcon size={18} />
                    </span>
                    <span className="rounded-full border border-gray-700 bg-gray-800 px-2.5 py-0.5 text-[11px] text-gray-300">
                      Virvi BEATs
                    </span>
                  </div>
                  <h3 className="mt-3 text-base font-semibold text-white">Attendance Token Contract</h3>
                  <p className="mt-1.5 text-xs leading-relaxed text-gray-400">
                    Issue verified Proof-of-Attendance BEATs for live virtual and in-person events, with custom artwork and
                    event windows.
                  </p>
                </div>
                <Link
                  href="/beats"
                  className="mt-4 block w-full rounded-lg border border-gray-700 bg-gray-800 px-3.5 py-2 text-center text-xs font-semibold text-gray-200 hover:bg-gray-700"
                >
                  Open Virvi BEATs →
                </Link>
              </div>
            </div>
          </section>
        )}
      </div>
    )
  }

  // Deduplicate splits/waterfalls across created, receiving, and sharedWithMe so a contract you both
  // created and receive from appears once with all applicable badges, while matching both filters.
  const mergedContracts = (() => {
    const map = new Map<
      string,
      { contract: SplitContractSummary; isCreator: boolean; isRecipient: boolean; isShared: boolean }
    >()
    const upsert = (c: SplitContractSummary, role: 'created' | 'receiving' | 'shared') => {
      const prev = map.get(c.id)
      if (!prev) {
        map.set(c.id, {
          contract: { ...c },
          isCreator: role === 'created',
          isRecipient: role === 'receiving',
          isShared: role === 'shared',
        })
        return
      }
      prev.contract = {
        ...prev.contract,
        mySharePercent: prev.contract.mySharePercent ?? c.mySharePercent,
        isPaybackRecipient: prev.contract.isPaybackRecipient || c.isPaybackRecipient,
        shareRole: prev.contract.shareRole ?? c.shareRole,
      }
      if (role === 'created') prev.isCreator = true
      if (role === 'receiving') prev.isRecipient = true
      if (role === 'shared') prev.isShared = true
    }
    for (const c of list?.created ?? []) upsert(c, 'created')
    for (const c of list?.receiving ?? []) upsert(c, 'receiving')
    for (const c of list?.sharedWithMe ?? []) upsert(c, 'shared')
    return [...map.values()]
  })()

  // Deduplicate vaults across created and participating the same way
  const mergedVaults = (() => {
    const map = new Map<string, { vault: CreatorVaultView; isCreator: boolean; isRecipient: boolean }>()
    for (const v of vaults.created) map.set(v.id, { vault: v, isCreator: true, isRecipient: false })
    for (const v of vaults.participating) {
      const prev = map.get(v.id)
      if (prev) prev.isRecipient = true
      else map.set(v.id, { vault: v, isCreator: false, isRecipient: true })
    }
    return [...map.values()]
  })()

  const matchesFilter = (item: { isCreator: boolean; isRecipient: boolean; isShared?: boolean }) => {
    if (roleFilter === 'created') return item.isCreator
    if (roleFilter === 'receiving') return item.isRecipient
    if (roleFilter === 'shared') return Boolean(item.isShared)
    return true
  }

  const visibleContracts = mergedContracts.filter(matchesFilter)
  const visibleVaults = mergedVaults.filter(matchesFilter)

  const totalAll = mergedContracts.length + mergedVaults.length
  const totalCreated =
    mergedContracts.filter((x) => x.isCreator).length + mergedVaults.filter((x) => x.isCreator).length
  const totalReceiving =
    mergedContracts.filter((x) => x.isRecipient).length + mergedVaults.filter((x) => x.isRecipient).length
  const totalShared = mergedContracts.filter((x) => x.isShared).length

  const filterChips: Array<{ key: 'all' | 'created' | 'receiving' | 'shared'; label: string; count: number }> = [
    { key: 'all', label: 'All', count: totalAll },
    { key: 'created', label: 'Created by You', count: totalCreated },
    { key: 'receiving', label: 'Recipient', count: totalReceiving },
    ...(totalShared > 0 ? [{ key: 'shared' as const, label: 'Shared With You', count: totalShared }] : []),
  ]

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader
        crumbs={['Workspace', 'Contracts']}
        title="Contracts"
        count={loading ? undefined : String(totalAll)}
        subtitle="Your deployed splits, waterfalls, vaults, and escrows on Polygon and Base."
        actions={
          <PrimaryButton type="button" onClick={() => openNewContractPicker('contracts')}>
            <PlusIcon size={16} /> New Contract
          </PrimaryButton>
        }
      />

      {error && (
        <p role="alert" className="rounded-xl border border-red-800 bg-red-950/50 p-3.5 text-sm text-red-200">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="rounded-xl border border-emerald-800 bg-emerald-950/50 p-3.5 text-sm text-emerald-200">
          {notice}
        </p>
      )}

      {/* Role filter chips */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter contracts">
          {filterChips.map((chip) => {
            const on = roleFilter === chip.key
            return (
              <button
                key={chip.key}
                type="button"
                aria-pressed={on}
                onClick={() => setRoleFilter(chip.key)}
                className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                  on
                    ? 'border-accent bg-accent/15 text-accent'
                    : 'border-gray-800 bg-gray-900 text-gray-300 hover:border-gray-700 hover:text-white'
                }`}
              >
                {chip.label} <span className="ml-1 tabular-nums opacity-70">{chip.count}</span>
              </button>
            )
          })}
        </div>
        {roleFilter === 'receiving' && (list?.knownWallets ?? []).length === 0 && (
          <p className="text-xs text-gray-400">
            Link a wallet in Settings or bind an Ethereum address on Virvi Proof so splits you receive appear here.
          </p>
        )}
      </div>

      {/* Unified Splits & Waterfalls */}
      <section aria-labelledby="your-contracts-heading">
        <h2 id="your-contracts-heading" className="sr-only">
          Your Contracts
        </h2>
        {loading ? (
          <div className="rounded-xl border border-gray-800 bg-gray-900/50 p-6 text-center text-sm text-gray-400">
            Loading your contracts…
          </div>
        ) : visibleContracts.length === 0 && visibleVaults.length === 0 ? (
          <div className="rounded-xl border border-gray-800 bg-gray-900/50 p-6 text-center text-sm text-gray-400">
            {roleFilter === 'all' ? (
              <>
                No contracts yet. Click <strong>New Contract</strong> above to deploy a split, waterfall, vault, or escrow.
              </>
            ) : roleFilter === 'receiving' ? (
              <>
                No contracts currently list your connected wallets as a recipient
                {(list?.knownWallets ?? []).length === 0
                  ? ' — link a wallet in Settings or bind an Ethereum address on Virvi Proof so splits you receive appear here.'
                  : '.'}
              </>
            ) : (
              'No contracts match this filter.'
            )}
          </div>
        ) : (
          <div className="space-y-2.5">
            {visibleContracts.map(({ contract, isCreator, isRecipient, isShared }) =>
              renderContractCard(contract, { isCreator, isRecipient, isShared }),
            )}
          </div>
        )}
      </section>

      {/* Deduplicated Vaults, Prize Pools & Escrows (shown when any match the active filter) */}
      {visibleVaults.length > 0 && (
        <section aria-labelledby="my-vaults-heading">
          <h2 id="my-vaults-heading" className="text-base font-semibold text-white">
            Vaults, Prize Pools &amp; Escrows ({visibleVaults.length})
          </h2>
          <div className="mt-3 space-y-2.5">
            {visibleVaults.map(({ vault: v, isCreator, isRecipient }) => (
              <div
                key={v.id}
                className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-gray-800 bg-gray-900/60 p-4"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-white">{v.name}</span>
                    <span className="rounded-full border border-cyan-800 bg-cyan-950/60 px-2 py-0.5 text-[10px] font-medium text-cyan-200">
                      {VAULT_KIND_LABELS[v.kind]}
                    </span>
                    <span className="rounded-full border border-gray-700 bg-gray-800 px-2 py-0.5 text-[10px] text-gray-300">
                      {v.chainLabel} · {v.tokenSymbol}
                    </span>
                    <span
                      className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                        v.status === 'deployed'
                          ? 'border-emerald-700 bg-emerald-950/70 text-emerald-300'
                          : 'border-amber-700 bg-amber-950/70 text-amber-200'
                      }`}
                    >
                      {v.status === 'deployed' ? 'Live On-Chain' : 'Draft'}
                    </span>
                    {isCreator && (
                      <span className="rounded-full border border-cyan-800/80 bg-cyan-950/60 px-2 py-0.5 text-[10px] font-medium text-cyan-200">
                        Creator
                      </span>
                    )}
                    {isRecipient && (
                      <span className="rounded-full border border-purple-700/80 bg-purple-950/60 px-2 py-0.5 text-[10px] font-semibold text-purple-200">
                        Participant
                      </span>
                    )}
                  </div>
                  <p className="font-mono text-xs text-gray-400">
                    {v.contractAddress ? v.contractAddress : 'Ready to deploy from your wallet'}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  {v.contractAddress && (
                    <button
                      type="button"
                      onClick={() => copyText(v.contractAddress!, `vault-${v.id}`)}
                      className="inline-flex items-center gap-1 rounded-lg border border-gray-700 bg-gray-800 px-2.5 py-1.5 text-xs text-gray-200 hover:bg-gray-700"
                    >
                      {copiedKey === `vault-${v.id}` ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
                      {copiedKey === `vault-${v.id}` ? 'Copied' : 'Copy'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setSelectedVaultId(v.id)}
                    className="rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-500"
                  >
                    Open
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  )
}

export default function ContractsPage() {
  return (
    <Suspense
      fallback={
        <div className="mx-auto max-w-5xl p-6 text-sm text-gray-400">
          Loading Contracts…
        </div>
      }
    >
      <ContractsContent />
    </Suspense>
  )
}
