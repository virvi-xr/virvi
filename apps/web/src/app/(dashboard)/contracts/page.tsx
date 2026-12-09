'use client'

import { Suspense, useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { useApi } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { requireSafeHttpUrl } from '@/lib/safe-url'
import { useI18n } from '@/lib/i18n/context'
import type { MessageKey } from '@/lib/i18n/messages'
import { rovingKeys, rovingTabIndex } from '@/lib/roving'
import { Breadcrumbs, PageHeader, PrimaryButton } from '@/components/ui'
import SponsorshipsWorkspace from '@/components/contracts/SponsorshipsWorkspace'
import CreatorVaultsWorkspace, { VAULT_KIND_LABEL_KEYS } from '@/components/contracts/CreatorVaultsWorkspace'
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
  const { t } = useI18n()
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
      setError(err instanceof Error ? err.message : t('contracts.loadErr'))
    } finally {
      setLoading(false)
    }
  }, [api, t])

  const loadChainState = useCallback(
    async (contractId: string, tokenAddr?: string) => {
      setLoadingChain(true)
      try {
        const state = await api.getSplitContractChain(contractId, tokenAddr)
        setChainState(state)
      } catch (err) {
        setError(err instanceof Error ? err.message : t('contracts.balancesErr'))
      } finally {
        setLoadingChain(false)
      }
    },
    [api, t],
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
        setError(err instanceof Error ? err.message : t('contracts.splitLoadErr'))
        setDetail(null)
      } finally {
        setLoading(false)
      }
    },
    [api, loadChainState, t],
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
      setNotice(t('contracts.paymentCancelled'))
    } else if (paymentQuery && selectedId) {
      setNotice(t('contracts.paymentReceived'))
    }
  }, [paymentQuery, selectedId, t])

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
            setNotice(t('contracts.deployedSplitNotice', { addr: res.contract.contractAddress ?? '' }))
            void loadChainState(res.contract.id)
            window.clearInterval(timer)
          } else if (res.contract.status === 'failed') {
            window.clearInterval(timer)
          }
        })
        .catch(() => {})
    }, 3000)
    return () => window.clearInterval(timer)
  }, [selectedId, detail, api, loadChainState, t])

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
    const exists = selectedChainCfg.tokens.some((tok) => tok.symbol === paybackToken)
    if (!exists) {
      const preferred =
        selectedChainCfg.tokens.find((tok) => tok.symbol === 'MANA') ??
        selectedChainCfg.tokens.find((tok) => tok.symbol === 'USDC') ??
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
      const msg = err instanceof Error ? err.message : t('contracts.resolvePaybackErr')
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
                error: err instanceof Error ? err.message : t('contracts.resolveRecipientErr'),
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
      setError(
        t('contracts.errNameMin', {
          kind: wizardKind === 'waterfall' ? t('contracts.kindWordWaterfall') : t('contracts.kindWordSplit'),
        }),
      )
      return
    }
    if (rows.length < 2 || rows.length > 50) {
      setError(t('contracts.errRecipientCount'))
      return
    }

    // Resolve all waterfall tranches (1..10) if in Waterfall mode
    const workingTranches = [...tranches]
    if (wizardKind === 'waterfall') {
      if (workingTranches.length < 1 || workingTranches.length > 10) {
        setError(t('contracts.errTrancheCount'))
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
              error: err instanceof Error ? err.message : t('contracts.resolveRecipientErr'),
            }
            setTranches(workingTranches)
            setError(t('contracts.errTranchePrefix', { n: String(i + 1), msg: workingTranches[i].error ?? '' }))
            return
          }
        }
        if (!workingTranches[i].address) {
          setError(t('contracts.errTrancheAddr', { n: String(i + 1) }))
          return
        }
        const cleanAmt = workingTranches[i].amount.trim().replace(/,/g, '')
        if (!/^\d+(?:\.\d+)?$/.test(cleanAmt) || Number(cleanAmt) <= 0) {
          setError(t('contracts.errTrancheAmt', { n: String(i + 1), token: paybackToken }))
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
          const msg = err instanceof Error ? err.message : t('contracts.errResolveController')
          setControllerError(msg)
          setError(t('contracts.errControllerPrefix', { msg }))
          return
        } finally {
          setControllerResolving(false)
        }
      }
      if (!resolvedCtrlAddr) {
        setError(t('contracts.errControllerRequired'))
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
            error: err instanceof Error ? err.message : t('contracts.resolveRecipientErr'),
          }
          setRows(working)
          setError(t('contracts.errRecipientPrefix', { n: String(i + 1), msg: working[i].error ?? '' }))
          return
        }
      }
    }
    setRows(working)

    if (working.some((r) => !r.address)) {
      setError(t('contracts.errResolveAll'))
      return
    }
    if (totalBps !== 10_000) {
      setError(t('contracts.errSum100', { pct: (totalBps / 100).toFixed(2) }))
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
                tranches: workingTranches.map((tr) => ({
                  recipient: tr.address,
                  inputLabel: tr.inputLabel,
                  resolvedSource: tr.resolvedSource,
                  amount: tr.amount.trim().replace(/,/g, ''),
                })),
              },
            }
          : {}),
      })
      setCreatedDraft(res.contract)
      setConfirmImmutable(false)
      setWizardStep('review')
    } catch (err) {
      setError(err instanceof Error ? err.message : t('contracts.errCreateDraft'))
    } finally {
      setBusyAction(false)
    }
  }

  async function handleDeploy(contract: SplitContractDetail, method: 'card' | 'credit' | 'admin') {
    if (!confirmImmutable) {
      setError(t('contracts.errConfirmImmutable'))
      return
    }
    setBusyAction(true)
    setError(null)
    setNotice(null)
    try {
      const res = await api.checkoutSplitContract(contract.id, { method, confirmImmutable: true })
      if (res.kind === 'stripe_redirect') {
        window.location.href = requireSafeHttpUrl(res.url, 'checkout URL')
        return
      }
      const deployedAddr = res.primaryAddress ?? res.waterfallAddress ?? res.contractAddress ?? ''
      setNotice(
        contract.kind === 'waterfall'
          ? t('contracts.deployedWaterfallNotice', { addr: deployedAddr })
          : t('contracts.deployedSplitNotice', { addr: deployedAddr }),
      )
      setWizardOpen(false)
      setCreatorOpen(false)
      setCreatedDraft(null)
      router.push(`/contracts?id=${contract.id}`)
      void loadDetail(contract.id)
    } catch (err) {
      setError(err instanceof Error ? err.message : t('contracts.errDeployFailed'))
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
      setNotice(t('contracts.retrySuccess', { addr: res.primaryAddress ?? res.waterfallAddress ?? res.contractAddress ?? '' }))
      await loadDetail(contractId)
    } catch (err) {
      setError(err instanceof Error ? err.message : t('contracts.retryErr'))
    } finally {
      setBusyAction(false)
    }
  }

  async function handleDeleteDraft(contractId: string) {
    setBusyAction(true)
    setError(null)
    try {
      await api.deleteSplitContract(contractId)
      setNotice(t('contracts.draftDeleted'))
      router.push('/contracts')
      await loadOverview()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('contracts.deleteDraftErr'))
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
      setNotice(nextValue ? t('contracts.autoDistOnNotice') : t('contracts.autoDistOffNotice'))
    } catch (err) {
      setError(err instanceof Error ? err.message : t('contracts.autoDistErr'))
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
      setNotice(t('contracts.distSubmitted', { tx: shortAddr(txHash) }))
      setTimeout(() => {
        void loadChainState(detail.id, customToken)
      }, 6000)
    } catch (err) {
      setError(err instanceof Error ? err.message : t('contracts.distErr'))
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
      setNotice(t('contracts.wfDistSubmitted', { tx: shortAddr(txHash) }))
      setTimeout(() => {
        void loadChainState(detail.id, customToken)
      }, 6000)
    } catch (err) {
      setError(err instanceof Error ? err.message : t('contracts.wfDistErr'))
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
      setNotice(t('contracts.forwardSubmitted', { amount: nb.formattedBalance, symbol: nb.symbol, tx: shortAddr(txHash) }))
      setTimeout(() => {
        void loadChainState(detail.id, customToken)
      }, 6000)
    } catch (err) {
      setError(err instanceof Error ? err.message : t('contracts.forwardErr', { symbol: nb.symbol }))
    } finally {
      setDistributingToken(null)
    }
  }

  async function resolveTrancheRow(key: string) {
    const row = tranches.find((tr) => tr.key === key)
    if (!row || !row.rawInput.trim()) return
    setTranches((prev) => prev.map((tr) => (tr.key === key ? { ...tr, resolving: true, error: null } : tr)))
    try {
      const res = await api.resolveContractRecipient(row.rawInput.trim())
      setTranches((prev) =>
        prev.map((tr) =>
          tr.key === key
            ? {
                ...tr,
                address: res.address,
                inputLabel: res.inputLabel,
                resolvedSource: res.resolvedSource,
                resolving: false,
                error: null,
              }
            : tr,
        ),
      )
    } catch (err) {
      setTranches((prev) =>
        prev.map((tr) =>
          tr.key === key
            ? { ...tr, resolving: false, error: err instanceof Error ? err.message : t('contracts.mutResolveErr') }
            : tr,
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
      setControllerError(err instanceof Error ? err.message : t('contracts.resolveCtrlErr'))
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
        <h1 className="text-2xl font-bold text-white">{t('contracts.crumbContracts')}</h1>
        <div className="rounded-2xl border border-gray-800 bg-gray-900/70 p-6 text-sm text-gray-300">
          {t('contracts.trialNotice')}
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
            crumbs={[
              t('contracts.crumbWorkspace'),
              { label: t('contracts.crumbContracts'), href: '/contracts' },
              detail?.name ?? t('contracts.crumbContract'),
            ]}
          />
          {detail?.canDelete && (
            <button
              type="button"
              disabled={busyAction}
              onClick={() => handleDeleteDraft(detail.id)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-red-900/70 bg-red-950/40 px-3 py-1.5 text-xs font-medium text-red-300 hover:bg-red-900/50 disabled:opacity-50"
            >
              <TrashIcon size={14} /> {t('contracts.deleteDraft')}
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
            {loading ? t('contracts.loadingSplit') : t('contracts.splitNotFound')}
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
                      {detail.kind === 'waterfall' ? t('contracts.badgeWaterfall') : t('contracts.badgeSplit')}
                    </span>
                    <span className="rounded-full border border-gray-700 bg-gray-800 px-2.5 py-0.5 text-xs font-medium text-gray-200">
                      {detail.chainLabel}
                    </span>
                    {detail.isMutable ? (
                      <span className="rounded-full border border-amber-700/80 bg-amber-950/60 px-2.5 py-0.5 text-xs font-semibold text-amber-200">
                        {t('contracts.badgeMutableCtrl', {
                          ctrl: detail.controllerInputLabel || shortAddr(detail.controllerAddress),
                        })}
                      </span>
                    ) : (
                      <span className="rounded-full border border-cyan-800/80 bg-cyan-950/50 px-2.5 py-0.5 text-xs font-medium text-cyan-200">
                        {t('contracts.badgeImmutableCut')}
                      </span>
                    )}
                    {detail.isPaybackRecipient && (
                      <span className="rounded-full border border-amber-700/80 bg-amber-950/60 px-2.5 py-0.5 text-xs font-medium text-amber-200">
                        {t('contracts.badgePaybackFirst')}
                      </span>
                    )}
                    {detail.mySharePercent && (
                      <span className="rounded-full border border-purple-700/80 bg-purple-950/60 px-2.5 py-0.5 text-xs font-medium text-purple-200">
                        {t('contracts.badgeYourShare', { pct: detail.mySharePercent })}
                      </span>
                    )}
                    {detail.shareRole && (
                      <span className="rounded-full border border-emerald-700/80 bg-emerald-950/60 px-2.5 py-0.5 text-xs font-medium text-emerald-200">
                        {detail.shareRole === 'distributor'
                          ? t('contracts.badgeSharedDist')
                          : t('contracts.badgeSharedView')}
                      </span>
                    )}
                    {detail.autoDistribute && (
                      <span className="rounded-full border border-teal-700/80 bg-teal-950/60 px-2.5 py-0.5 text-xs font-medium text-teal-200">
                        {t('contracts.badgeAutoOn')}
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
                    {busyAction ? t('contracts.retrying') : t('contracts.retryDeploy')}
                  </button>
                )}
              </div>

              {detail.deployError && (
                <p className="mt-4 rounded-xl border border-red-800/70 bg-red-950/30 p-3 text-xs text-red-200">
                  {t('contracts.lastDeployErr', { err: detail.deployError })}
                </p>
              )}

              {/* Unpaid Draft Checkout Box */}
              {(detail.status === 'draft' || (detail.status === 'failed' && !detail.canRetryDeploy)) && (detail.role === 'owner' || detail.role === 'both') && (
                <div className="mt-5 rounded-xl border border-amber-800/70 bg-amber-950/20 p-4 space-y-4">
                  <p className="text-xs leading-relaxed text-amber-200">
                    <strong>{t('contracts.warnImmutableStrong')}</strong>{' '}
                    {detail.kind === 'waterfall'
                      ? t('contracts.warnImmutableWaterfall')
                      : t('contracts.warnImmutableSplit')}{' '}
                    {t('contracts.warnImmutableTail')}{' '}
                    <strong className="text-white">{formatUsd(detail.quote.amountCents)}</strong>{' '}
                    {t('contracts.warnZeroCut')}
                  </p>
                  <label className="flex items-start gap-2.5 text-xs text-gray-200">
                    <input
                      type="checkbox"
                      checked={confirmImmutable}
                      onChange={(e) => setConfirmImmutable(e.target.checked)}
                      className="mt-0.5 rounded border-gray-600 bg-gray-900"
                    />
                    <span>
                      {t('contracts.confirmCheck1')}
                      {detail.kind === 'waterfall' ? t('contracts.confirmCheckWfPart') : ''}{' '}
                      {t('contracts.confirmCheck2')}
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
                        {busyAction ? t('contracts.deploying') : t('contracts.deployFreeSepolia')}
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
                            {busyAction
                              ? t('contracts.deploying')
                              : t('contracts.deployFreeAdmin', { chain: detail.chainLabel })}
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
                              ? t('contracts.deploying')
                              : t('contracts.useAccountCredit', {
                                  usd: ((config?.creditCents ?? 0) / 100).toFixed(2),
                                })}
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
                            {t('contracts.payByCard', { price: formatUsd(detail.quote.amountCents) })}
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
                          ? t('contracts.wfPaymentAddress', { chain: detail.chainLabel })
                          : t('contracts.splitContractAddress', { chain: detail.chainLabel })}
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
                          {copiedKey === 'addr' ? t('contracts.copied') : t('contracts.copy')}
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
                            {t('contracts.blockExplorer')} <ArrowUpRightIcon size={13} />
                          </a>
                        )}
                        {detail.splitsAppUrl && (
                          <a
                            href={detail.splitsAppUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-blue-300 underline underline-offset-2 hover:text-white"
                          >
                            {t('contracts.verifySplitsOrg')} <ArrowUpRightIcon size={13} />
                          </a>
                        )}
                        {(detail.waterfall?.explorerTxUrl ?? detail.explorerTxUrl) && (
                          <a
                            href={(detail.waterfall?.explorerTxUrl ?? detail.explorerTxUrl)!}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-gray-400 underline underline-offset-2 hover:text-white"
                          >
                            {t('contracts.deployTxLink', {
                              tx: shortAddr(detail.waterfall?.txHash ?? detail.deployTxHash),
                            })}{' '}
                            <ArrowUpRightIcon size={13} />
                          </a>
                        )}
                      </div>

                      {detail.kind === 'waterfall' && detail.contractAddress && (
                        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-gray-800/80 pt-3 text-xs text-gray-400">
                          <div className="min-w-0">
                            <span className="text-gray-300">{t('contracts.pairedDownstream')}</span>{' '}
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
                                {t('contracts.explorer')}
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
                        {detail.kind === 'waterfall' ? t('contracts.howWfWorks') : t('contracts.howSplitWorks')}
                      </h2>
                      <ul className="mt-2 space-y-1.5 text-gray-400">
                        <li>
                          <strong className="text-gray-200">{t('contracts.guideDclStrong')}</strong>{' '}
                          {t('contracts.guideDcl1')}{' '}
                          {detail.kind === 'waterfall'
                            ? t('contracts.guideDclAddrWf')
                            : t('contracts.guideDclAddrSplit')}{' '}
                          {t('contracts.guideDcl2')} <em>{t('contracts.guideDclBeneficiary')}</em>{' '}
                          {t('contracts.guideDcl3')}
                        </li>
                        {detail.kind === 'waterfall' && detail.waterfall ? (
                          <>
                            <li>
                              <strong className="text-gray-200">{t('contracts.guideThresholdStrong')}</strong>{' '}
                              {t('contracts.guideThreshold1')}{' '}
                              <strong className="text-white">
                                {detail.waterfall.paybackAmountDisplay} {detail.waterfall.paybackTokenSymbol}
                              </strong>{' '}
                              {t('contracts.guideThreshold2', {
                                recipient:
                                  detail.waterfall.paybackInputLabel || shortAddr(detail.waterfall.paybackRecipient),
                              })}
                            </li>
                            <li>
                              <strong className="text-gray-200">{t('contracts.guideOtherTokensStrong')}</strong>{' '}
                              {t('contracts.guideOtherTokens1')}{' '}
                              <strong className="text-white">{detail.waterfall.paybackTokenSymbol}</strong>{' '}
                              {t('contracts.guideOtherTokens2')}
                            </li>
                          </>
                        ) : (
                          <>
                            <li>
                              <strong className="text-gray-200">{t('contracts.guideDonationsStrong')}</strong>{' '}
                              {t('contracts.guideDonationsBody')}
                            </li>
                            <li>
                              <strong className="text-gray-200">
                                {t('contracts.guideAnyPayoutStrong', { chain: detail.chainLabel })}
                              </strong>{' '}
                              {t('contracts.guideAnyPayoutBody')}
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
                        alt={t('contracts.qrAltFor', {
                          addr: (detail.primaryAddress ?? detail.contractAddress)!,
                        })}
                        className="h-44 w-44 rounded-lg bg-white p-1.5"
                      />
                      <span className="mt-2 text-[11px] text-gray-400">
                        {t('contracts.scanToSend', { chain: detail.chainLabel })}
                      </span>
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
                        {t('contracts.paybackProgressTitle', { token: detail.waterfall.paybackTokenSymbol })}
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
                            ? t('contracts.paybackCompleteBadge')
                            : t('contracts.paybackPctBadge', {
                                pct: chainState.waterfall.progressPercent.toFixed(2),
                              })}
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 text-xs text-gray-400">
                      {t('contracts.wfLiveDesc1', { chain: detail.chainLabel })}{' '}
                      <strong>{t('contracts.wfLiveDescStrong')}</strong> {t('contracts.wfLiveDesc2')}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={loadingChain}
                    onClick={() => loadChainState(detail.id, customToken)}
                    className="rounded-lg border border-gray-700 bg-gray-800 px-3 py-1.5 text-xs font-medium text-gray-200 hover:bg-gray-700 disabled:opacity-50"
                  >
                    {loadingChain ? t('contracts.refreshing') : t('contracts.refreshOnChain')}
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
                          <dt className="text-[11px] uppercase text-gray-400">{t('contracts.paidBackSoFar')}</dt>
                          <dd className="mt-1 font-mono text-base font-bold text-emerald-300">
                            {chainState.waterfall.formattedPaidBack} {chainState.waterfall.paybackTokenSymbol}
                          </dd>
                        </div>
                        <div className="rounded-xl border border-gray-800 bg-gray-950/70 p-3.5">
                          <dt className="text-[11px] uppercase text-gray-400">{t('contracts.remainingPayback')}</dt>
                          <dd className="mt-1 font-mono text-base font-bold text-amber-200">
                            {chainState.waterfall.formattedRemainingPayback} {chainState.waterfall.paybackTokenSymbol}
                          </dd>
                        </div>
                        <div className="rounded-xl border border-gray-800 bg-gray-950/70 p-3.5">
                          <dt className="text-[11px] uppercase text-gray-400">{t('contracts.paybackTarget')}</dt>
                          <dd className="mt-1 font-mono text-base font-bold text-white">
                            {chainState.waterfall.formattedThreshold} {chainState.waterfall.paybackTokenSymbol}
                          </dd>
                        </div>
                        <div className="rounded-xl border border-gray-800 bg-gray-950/70 p-3.5">
                          <dt className="text-[11px] uppercase text-gray-400">{t('contracts.waitingInWf')}</dt>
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
                          {t('contracts.seqTranchesTitle', { count: chainState.waterfall.trancheProgress!.length })}
                        </p>
                        {chainState.waterfall.trancheProgress!.map((tr, idx) => (
                          <div
                            key={`${tr.address}-${idx}`}
                            className="rounded-xl border border-gray-800 bg-gray-950/70 p-3 space-y-1.5"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="rounded bg-indigo-950 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-indigo-300">
                                  #{idx + 1}
                                </span>
                                <span className="font-semibold text-white">{tr.inputLabel || shortAddr(tr.address)}</span>
                                <code className="font-mono text-[11px] text-gray-400">{shortAddr(tr.address)}</code>
                              </div>
                              <div className="flex items-center gap-2">
                                <span className="font-mono text-gray-200">
                                  {tr.formattedPaid} / {tr.amountDisplay} {chainState.waterfall!.paybackTokenSymbol}
                                </span>
                                <span
                                  className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                                    tr.status === 'paid'
                                      ? 'border-emerald-800 bg-emerald-950/70 text-emerald-300'
                                      : tr.status === 'in_progress'
                                        ? 'border-indigo-700 bg-indigo-950/70 text-indigo-200'
                                        : 'border-gray-700 bg-gray-900 text-gray-400'
                                  }`}
                                >
                                  {tr.status === 'paid'
                                    ? t('contracts.tranchePaid')
                                    : tr.status === 'in_progress'
                                      ? t('contracts.trancheActive')
                                      : t('contracts.trancheQueued')}
                                </span>
                              </div>
                            </div>
                            <div className="h-1.5 w-full overflow-hidden rounded-full bg-gray-800">
                              <div
                                className={`h-full transition-all ${
                                  tr.status === 'paid' ? 'bg-emerald-500' : 'bg-indigo-500'
                                }`}
                                style={{ width: `${Math.min(100, Math.max(0, tr.progressPercent))}%` }}
                              />
                            </div>
                          </div>
                        ))}
                      </div>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-gray-800 bg-gray-950/70 p-4">
                      <div className="text-xs text-gray-300">
                        <strong className="text-white">{t('contracts.step1ReleaseStrong')}</strong>{' '}
                        {t('contracts.step1ReleaseBody', {
                          token: chainState.waterfall.paybackTokenSymbol,
                          target: chainState.waterfall.formattedThreshold,
                        })}
                      </div>
                      <button
                        type="button"
                        disabled={!chainState.waterfall.hasWaitingPayback || distributingToken === 'waterfall-main'}
                        onClick={() => handleWaterfallDistribute()}
                        className="shrink-0 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500 disabled:cursor-not-allowed disabled:bg-gray-800 disabled:text-gray-500"
                      >
                        {distributingToken === 'waterfall-main'
                          ? t('contracts.confirmInWallet')
                          : chainState.waterfall.hasWaitingPayback
                            ? t('contracts.distributeWfBtn', {
                                amount: chainState.waterfall.formattedWaitingPayback,
                                token: chainState.waterfall.paybackTokenSymbol,
                              })
                            : t('contracts.nothingWaitingWf')}
                      </button>
                    </div>

                    {chainState.waterfall.nonPaybackBalances.length > 0 && (
                      <div className="rounded-xl border border-amber-800/70 bg-amber-950/20 p-4 space-y-3">
                        <p className="text-xs text-amber-200">
                          <strong>{t('contracts.nonPaybackStrong')}</strong>{' '}
                          {t('contracts.nonPayback1', { token: chainState.waterfall.paybackTokenSymbol })}{' '}
                          <em>{t('contracts.nonPaybackNot')}</em> {t('contracts.nonPayback2')}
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
                                  ? t('contracts.confirmInWallet')
                                  : t('contracts.forwardToSplit', { symbol: nb.symbol })}
                              </button>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </>
                ) : (
                  <div className="rounded-xl border border-gray-800 bg-gray-950/60 p-6 text-center text-xs text-gray-400">
                    {t('contracts.readingPayback', { chain: detail.chainLabel })}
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
                      {detail.kind === 'waterfall'
                        ? t('contracts.downstreamBalancesTitle')
                        : t('contracts.waitingBalancesTitle')}
                    </h2>
                    <p className="mt-0.5 text-xs text-gray-400">
                      {t('contracts.distributeDesc1')} <strong>{t('contracts.distributeDescStrong')}</strong>{' '}
                      {t('contracts.distributeDesc2')}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={loadingChain}
                    onClick={() => loadChainState(detail.id, customToken)}
                    className="rounded-lg border border-gray-700 bg-gray-800 px-3 py-1.5 text-xs font-medium text-gray-200 hover:bg-gray-700 disabled:opacity-50"
                  >
                    {loadingChain ? t('contracts.refreshing') : t('contracts.refreshOnChain')}
                  </button>
                </div>

                {/* Auto-Distribute Control Bar */}
                <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-gray-800 bg-gray-950/70 px-4 py-3 text-xs">
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-white">{t('contracts.autoDistTitle')}</span>
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                          detail.autoDistribute
                            ? 'border-emerald-700 bg-emerald-950/70 text-emerald-300'
                            : 'border-gray-700 bg-gray-800 text-gray-300'
                        }`}
                      >
                        {detail.autoDistribute ? t('contracts.on') : t('contracts.off')}
                      </span>
                    </div>
                    <p className="text-gray-400">
                      {detail.autoDistribute ? t('contracts.autoDistOnDesc') : t('contracts.autoDistOffDesc')}
                    </p>
                    {detail.lastAutoDistributeAt && (
                      <p className="text-[11px] text-gray-400">
                        {t('contracts.lastAutoPayout', {
                          time: new Date(detail.lastAutoDistributeAt).toLocaleString(),
                        })}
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
                        {t('contracts.lastAutoNote', { err: detail.lastAutoDistributeError })}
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
                        ? t('contracts.saving')
                        : detail.autoDistribute
                          ? t('contracts.turnOffAuto')
                          : t('contracts.enableAuto')}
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
                    {t('contracts.checkTokenAria')}
                  </label>
                  <input
                    id="custom-token-input"
                    type="text"
                    value={customToken}
                    onChange={(e) => setCustomToken(e.target.value)}
                    placeholder={t('contracts.checkTokenPlaceholder')}
                    className="w-full max-w-md rounded-lg border border-gray-700 bg-gray-950 px-3 py-1.5 font-mono text-xs text-white placeholder-gray-500"
                  />
                  <button
                    type="submit"
                    disabled={loadingChain || !customToken.trim()}
                    className="rounded-lg border border-gray-700 bg-gray-800 px-3 py-1.5 text-xs font-medium text-gray-200 hover:bg-gray-700 disabled:opacity-50"
                  >
                    {t('contracts.checkTokenBtn')}
                  </button>
                </form>

                <div className="mt-4 space-y-2.5">
                  {loadingChain && !chainState ? (
                    <div className="rounded-xl border border-gray-800 bg-gray-950/60 p-6 text-center text-xs text-gray-400">
                      {t('contracts.readingBalances', { chain: detail.chainLabel })}
                    </div>
                  ) : (chainState?.balances ?? []).length === 0 ? (
                    <div className="rounded-xl border border-gray-800 bg-gray-950/60 p-6 text-center text-xs text-gray-400">
                      {t('contracts.noBalanceData')}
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
                            ? t('contracts.confirmInWallet')
                            : bal.hasBalance
                              ? t('contracts.distributeTokenBtn', { symbol: bal.symbol })
                              : t('contracts.nothingWaiting')}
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
                  <h2 className="text-lg font-semibold text-white">{t('contracts.stage1Title')}</h2>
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
                        {t('contracts.stage1Note', { token: detail.waterfall.paybackTokenSymbol })}
                      </p>
                    </div>
                    <span className="font-mono text-sm font-bold text-indigo-300">
                      {t('contracts.firstAmount', {
                        amount: detail.waterfall.paybackAmountDisplay,
                        token: detail.waterfall.paybackTokenSymbol,
                      })}
                    </span>
                  </div>
                </div>
              )}

              <div>
                <h2 id="split-recipients-heading" className="text-lg font-semibold text-white">
                  {detail.kind === 'waterfall'
                    ? t('contracts.stage2Title', { count: detail.recipients.length })
                    : t('contracts.immutableRecipientsTitle', { count: detail.recipients.length })}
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
                  {t('contracts.recentActivityTitle')}
                </h2>
                <p className="mt-0.5 text-xs text-gray-400">
                  {t('contracts.recentActivityDesc', {
                    wfPart: detail.kind === 'waterfall' ? t('contracts.recentActivityWfPart') : '',
                    chain: detail.chainLabel,
                  })}
                </p>
                {loadingChain && !chainState ? (
                  <p className="mt-4 text-xs text-gray-400">{t('contracts.loadingHistory')}</p>
                ) : (chainState?.history ?? []).length === 0 ? (
                  <p className="mt-4 rounded-xl border border-gray-800 bg-gray-950/50 p-5 text-center text-xs text-gray-400">
                    {t('contracts.noHistory')}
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
                                ? t('contracts.evDistributed')
                                : ev.kind === 'waterfall'
                                  ? t('contracts.evWaterfall')
                                  : ev.kind === 'recovery'
                                    ? t('contracts.evRecovery')
                                    : t('contracts.evReceived')}
                            </span>
                            <span className="font-mono text-sm font-bold text-white">
                              {ev.formattedAmount} {ev.tokenSymbol}
                            </span>
                            {ev.fromAddress && (
                              <span className="text-gray-400">
                                {t('contracts.fromAddr', { addr: shortAddr(ev.fromAddress) })}
                              </span>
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
              t('contracts.crumbWorkspace'),
              {
                label: t('contracts.crumbContracts'),
                onClick: () => {
                  setWizardOpen(false)
                  closeNewContractPicker()
                  setError(null)
                },
              },
              ...(creatorOpen
                ? [
                    {
                      label: t('contracts.crumbNewContract'),
                      onClick: () => {
                        setWizardOpen(false)
                        setError(null)
                      },
                    },
                  ]
                : []),
              wizardKind === 'waterfall' ? t('contracts.crumbNewWaterfall') : t('contracts.crumbNewSplit'),
            ]}
          />
          <span className="font-mono text-xs text-gray-400">
            {wizardStep === 'edit'
              ? wizardKind === 'waterfall'
                ? t('contracts.wizardStep1Wf')
                : t('contracts.wizardStep1Split')
              : t('contracts.wizardStep2')}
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
                {wizardKind === 'waterfall' ? t('contracts.wizardTitleWf') : t('contracts.wizardTitleSplit')}
              </h1>
              <p className="mt-1 text-sm text-gray-400">
                {wizardKind === 'waterfall' ? (
                  <>
                    {t('contracts.wizardDescWf1')} <strong>Waterfall + PushSplit</strong> {t('contracts.wizardDescWf2')}{' '}
                    <strong>0%</strong> {t('contracts.wizardDescWf3')}
                  </>
                ) : (
                  <>
                    {t('contracts.wizardDescSplit1')} <strong>0%</strong> {t('contracts.wizardDescWf3')}
                  </>
                )}
              </p>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="split-name" className="block text-xs font-semibold uppercase tracking-wide text-gray-300">
                  {wizardKind === 'waterfall' ? t('contracts.vaultContractName') : t('contracts.splitNameLabel')}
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
                      ? t('contracts.wfNamePlaceholder')
                      : t('contracts.splitNamePlaceholder')
                  }
                  className="mt-1.5 w-full rounded-lg border border-gray-700 bg-gray-950 px-3.5 py-2 text-sm text-white placeholder-gray-500"
                />
              </div>
              <div>
                <label htmlFor="split-chain" className="block text-xs font-semibold uppercase tracking-wide text-gray-300">
                  {t('contracts.vaultNetwork')}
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
                {t('contracts.vaultDescOptional')}
              </label>
              <input
                id="split-desc"
                type="text"
                maxLength={400}
                value={draftDescription}
                onChange={(e) => setDraftDescription(e.target.value)}
                placeholder={
                  wizardKind === 'waterfall'
                    ? t('contracts.wfDescPlaceholder')
                    : t('contracts.splitDescPlaceholder')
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
                      {t('contracts.stage1TranchesHeading', { count: tranches.length })}
                    </h2>
                    <p className="mt-0.5 text-xs text-gray-400">{t('contracts.stage1TranchesDesc')}</p>
                  </div>
                  <button
                    type="button"
                    disabled={tranches.length >= 10}
                    onClick={() => setTranches((prev) => [...prev, makeTranche()])}
                    className="inline-flex items-center gap-1 rounded-lg border border-indigo-700 bg-indigo-950/70 px-3 py-1.5 text-xs font-semibold text-indigo-200 hover:bg-indigo-900/60 disabled:opacity-40"
                  >
                    <PlusIcon size={13} /> {t('contracts.addTranche')}
                  </button>
                </div>

                <div>
                  <label htmlFor="payback-token" className="block text-xs font-semibold uppercase tracking-wide text-gray-300">
                    {t('contracts.paybackTokenLabel', { chain: selectedChainCfg?.shortLabel ?? 'Polygon' })}
                  </label>
                  <select
                    id="payback-token"
                    value={paybackToken}
                    onChange={(e) => setPaybackToken(e.target.value)}
                    className="mt-1.5 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-sm text-white"
                  >
                    {(selectedChainCfg?.tokens ?? []).map((tok) => (
                      <option key={tok.symbol} value={tok.symbol}>
                        {tok.symbol} — {tok.name}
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
                          {idx === 0
                            ? t('contracts.tranchePaidFirst', { n: idx + 1 })
                            : t('contracts.tranchePaidAfter', { n: idx + 1, prev: idx })}
                        </span>
                        {tranches.length > 1 && (
                          <button
                            type="button"
                            onClick={() => setTranches((prev) => prev.filter((item) => item.key !== tr.key))}
                            className="text-[11px] text-gray-400 hover:text-red-300"
                          >
                            {t('contracts.remove')}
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
                              placeholder={t('contracts.trancheRecPlaceholder')}
                              aria-label={t('contracts.trancheRecAria', { n: idx + 1 })}
                              className="w-full rounded-lg border border-gray-700 bg-gray-900 px-3 py-2 text-xs text-white placeholder-gray-500"
                            />
                            <button
                              type="button"
                              disabled={tr.resolving || !tr.rawInput.trim()}
                              onClick={() => void resolveTrancheRow(tr.key)}
                              className="shrink-0 rounded-lg border border-gray-700 bg-gray-800 px-3 py-2 text-xs font-medium text-gray-200 hover:bg-gray-700 disabled:opacity-40"
                            >
                              {tr.resolving ? '…' : t('contracts.resolve')}
                            </button>
                          </div>
                          {tr.address && (
                            <p className="mt-1.5 font-mono text-[11px] text-emerald-300">
                              {t('contracts.resolvedCheck', { addr: tr.address })}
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
                            placeholder={t('contracts.vaultAmtPlaceholder', { token: paybackToken })}
                            aria-label={t('contracts.trancheAmtAria', { n: idx + 1, token: paybackToken })}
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
                <h2 className="text-sm font-semibold text-white">{t('contracts.mutabilityTitle')}</h2>
                <p className="mt-0.5 text-xs text-gray-400">{t('contracts.mutabilityDesc')}</p>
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
                  <p className="text-xs font-semibold text-emerald-300">{t('contracts.immutableOptionTitle')}</p>
                  <p className="mt-1 text-[11px] text-gray-400">
                    {t('contracts.immutableOptionDesc1')} <code className="font-mono">owner = 0x0</code>
                    {t('contracts.immutableOptionDesc2')}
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
                  <p className="text-xs font-semibold text-amber-300">{t('contracts.mutableOptionTitle')}</p>
                  <p className="mt-1 text-[11px] text-gray-400">{t('contracts.mutableOptionDesc')}</p>
                </button>
              </div>
              {draftIsMutable && (
                <div className="pt-1">
                  <label htmlFor="split-controller-input" className="block text-xs font-semibold uppercase tracking-wide text-amber-200">
                    {t('contracts.controllerWalletLabel')}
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
                      placeholder={t('contracts.controllerPlaceholder')}
                      className="w-full rounded-lg border border-amber-800/70 bg-gray-900 px-3 py-2 text-xs text-white placeholder-gray-500"
                    />
                    <button
                      type="button"
                      disabled={controllerResolving || !controllerRawInput.trim()}
                      onClick={() => void resolveController()}
                      className="shrink-0 rounded-lg border border-amber-700 bg-amber-950/60 px-3 py-2 text-xs font-medium text-amber-200 hover:bg-amber-900/60 disabled:opacity-40"
                    >
                      {controllerResolving ? '…' : t('contracts.resolve')}
                    </button>
                  </div>
                  {controllerAddress && (
                    <p className="mt-1.5 font-mono text-[11px] text-emerald-300">
                      {t('contracts.controllerResolved', { addr: controllerAddress })}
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
                      ? t('contracts.stage2RecipientsHeading', { count: rows.length })
                      : t('contracts.recipientsHeading', { count: rows.length })}
                  </h2>
                  <p className="text-xs text-gray-400">
                    {t('contracts.recipientsHint1')} <code className="text-gray-300">0x</code>{' '}
                    {t('contracts.recipientsHint2')}
                    <code className="text-gray-300">name.dcl.eth</code>
                    {t('contracts.recipientsHint3')}
                    <code className="text-gray-300">name.eth</code>).
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={splitEvenly}
                    className="rounded-lg border border-gray-700 bg-gray-800 px-3 py-1.5 text-xs font-medium text-gray-200 hover:bg-gray-700"
                  >
                    {t('contracts.splitEvenly')}
                  </button>
                  <button
                    type="button"
                    disabled={rows.length >= 50}
                    onClick={() => setRows((prev) => [...prev, makeRow('')])}
                    className="inline-flex items-center gap-1 rounded-lg border border-blue-800 bg-blue-950/60 px-3 py-1.5 text-xs font-semibold text-blue-200 hover:bg-blue-900/60 disabled:opacity-40"
                  >
                    <PlusIcon size={14} /> {t('contracts.addRecipient')}
                  </button>
                </div>
              </div>

              <div className="space-y-2.5">
                {rows.map((r, idx) => (
                  <div key={r.key} className="rounded-xl border border-gray-800 bg-gray-950/70 p-3.5">
                    <div className="grid gap-2.5 sm:grid-cols-[1fr,130px,auto]">
                      <div>
                        <label htmlFor={`rec-input-${r.key}`} className="sr-only">
                          {t('contracts.recInputAria', { n: idx + 1 })}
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
                            placeholder={t('contracts.recInputPlaceholder')}
                            className="w-full rounded-lg border border-gray-700 bg-gray-900 px-3 py-2 text-xs text-white placeholder-gray-500"
                          />
                          <button
                            type="button"
                            disabled={r.resolving || !r.rawInput.trim()}
                            onClick={() => void resolveRow(r.key)}
                            className="shrink-0 rounded-lg border border-gray-700 bg-gray-800 px-3 py-2 text-xs font-medium text-gray-200 hover:bg-gray-700 disabled:opacity-40"
                          >
                            {r.resolving ? '…' : t('contracts.resolve')}
                          </button>
                        </div>
                      </div>

                      <div>
                        <label htmlFor={`rec-pct-${r.key}`} className="sr-only">
                          {t('contracts.recPctAria', { n: idx + 1 })}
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
                        aria-label={t('contracts.removeRecAria', { n: idx + 1 })}
                        onClick={() => setRows((prev) => prev.filter((x) => x.key !== r.key))}
                        className="rounded-lg border border-gray-800 bg-gray-900 px-2.5 py-2 text-gray-400 hover:text-red-300 disabled:opacity-30"
                      >
                        <TrashIcon size={15} />
                      </button>
                    </div>

                    {r.address && (
                      <p className="mt-2 flex flex-wrap items-center gap-2 font-mono text-[11px] text-emerald-300">
                        <span>{t('contracts.resolvedCheck', { addr: r.address })}</span>
                        {r.inputLabel && <span className="text-gray-400">({r.inputLabel})</span>}
                      </p>
                    )}
                    {r.error && <p className="mt-1.5 text-[11px] text-red-300">{r.error}</p>}
                  </div>
                ))}
              </div>

              <div className="flex flex-wrap items-center justify-between rounded-xl border border-gray-800 bg-gray-950/70 px-4 py-3 text-sm">
                <span className="text-gray-300">{t('contracts.totalAllocation')}</span>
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
                  <strong className="text-white">{t('contracts.autoDistCheckStrong')}</strong>
                  <span className="mt-0.5 block text-gray-400">{t('contracts.autoDistCheckDesc')}</span>
                </span>
              </label>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
              <p className="text-xs text-gray-400">
                {t('contracts.deployCostPrefix', { chain: selectedChainCfg?.label ?? 'Polygon' })}{' '}
                <strong className="text-white">{formatUsd(selectedChainCfg?.quote.amountCents ?? 900)}</strong>{' '}
                {t('contracts.zeroCutShort')}
              </p>
              <button
                type="submit"
                disabled={busyAction || !sumOk}
                className="rounded-lg bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
              >
                {busyAction
                  ? t('contracts.validating')
                  : wizardKind === 'waterfall'
                    ? t('contracts.reviewWfCta')
                    : t('contracts.reviewSplitCta')}
              </button>
            </div>
          </form>
        ) : (
          createdDraft && (
            <section className="space-y-6 rounded-2xl border border-gray-800 bg-gray-900/70 p-6">
              <div>
                <h1 className="text-2xl font-bold text-white">
                  {createdDraft.kind === 'waterfall'
                    ? t('contracts.reviewTitleWf')
                    : t('contracts.reviewTitleSplit')}
                </h1>
                <p className="mt-1 text-sm text-gray-400">
                  {t('contracts.reviewSubtitle1')}
                  {createdDraft.kind === 'waterfall' ? t('contracts.confirmCheckWfPart') : ''}{' '}
                  {t('contracts.reviewSubtitle2')}{' '}
                  <strong className="text-white">{createdDraft.chainLabel}</strong>.
                </p>
              </div>

              <div className="rounded-xl border border-amber-700/80 bg-amber-950/30 p-4 text-xs leading-relaxed text-amber-100">
                <p className="font-bold text-amber-300">
                  {createdDraft.kind === 'waterfall' ? t('contracts.permWarnWf') : t('contracts.permWarnSplit')}
                </p>
                <p className="mt-1">
                  {createdDraft.kind === 'waterfall' && createdDraft.waterfall ? (
                    <>
                      {t('contracts.permWarnBodyWf1')} <strong>0xSplits WaterfallModule</strong>{' '}
                      {t('contracts.permWarnBodyWf2')}{' '}
                      <code className="text-amber-200">{createdDraft.waterfall.factoryAddress}</code>
                      {t('contracts.permWarnBodyWf3')} <strong>0xSplits v2.2 PushSplit</strong>{' '}
                      {t('contracts.permWarnBodyWf2')}{' '}
                      <code className="text-amber-200">{createdDraft.factoryAddress}</code>,{' '}
                      <code className="text-amber-200">owner = 0x0000…0000</code>
                      {t('contracts.permWarnBodyWf4')}
                    </>
                  ) : (
                    <>
                      {t('contracts.permWarnBodySplit1')} <strong>0xSplits v2.2 PushSplit</strong>{' '}
                      {t('contracts.permWarnBodySplit2')}{' '}
                      <code className="text-amber-200">{createdDraft.factoryAddress}</code>{' '}
                      {t('contracts.permWarnBodySplit3')}{' '}
                      <code className="text-amber-200">owner = 0x0000…0000</code>
                      {t('contracts.permWarnBodySplit4')}
                    </>
                  )}
                </p>
              </div>

              {createdDraft.kind === 'waterfall' && createdDraft.waterfall && (
                <div className="rounded-xl border border-indigo-900/70 bg-indigo-950/20 p-4 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold uppercase tracking-wide text-indigo-300">
                      {t('contracts.stage1Title')}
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
                    {t('contracts.reviewOtherTokensSkip', { token: createdDraft.waterfall.paybackTokenSymbol })}
                  </p>
                </div>
              )}

              <div>
                {createdDraft.kind === 'waterfall' && (
                  <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-gray-400">
                    {t('contracts.stage2AfterPayback')}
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
                  <dt className="text-[11px] uppercase text-gray-400">{t('contracts.vaultNetwork')}</dt>
                  <dd className="mt-1 text-sm font-semibold text-white">{createdDraft.chainLabel}</dd>
                </div>
                <div className="rounded-xl border border-gray-800 bg-gray-950/70 p-3.5">
                  <dt className="text-[11px] uppercase text-gray-400">{t('contracts.setupDeployCost')}</dt>
                  <dd className="mt-1 font-mono text-sm font-bold text-white">
                    {formatUsd(createdDraft.quote.amountCents)}
                  </dd>
                </div>
                <div className="rounded-xl border border-gray-800 bg-gray-950/70 p-3.5">
                  <dt className="text-[11px] uppercase text-gray-400">{t('contracts.virviCutRevenue')}</dt>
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
                  {t('contracts.reviewCheck1')}{' '}
                  <strong>{t('contracts.reviewCheckStrong')}</strong>.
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
                  {t('contracts.editRecipients')}
                </button>
                <div className="flex flex-wrap gap-2">
                  {createdDraft.quote.isTestnet ? (
                    <button
                      type="button"
                      disabled={busyAction || !confirmImmutable || !config?.deployerReady}
                      onClick={() => handleDeploy(createdDraft, 'credit')}
                      className="rounded-lg bg-blue-600 px-5 py-2.5 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
                    >
                      {busyAction ? t('contracts.deployingSepolia') : t('contracts.deployFreeTestnet')}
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
                          {busyAction
                            ? t('contracts.deploying')
                            : t('contracts.deployFreeAdmin', { chain: createdDraft.chainLabel })}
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
                            ? t('contracts.deploying')
                            : t('contracts.useAccountCreditShort', {
                                usd: ((config?.creditCents ?? 0) / 100).toFixed(2),
                              })}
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
                          {t('contracts.payByCard', { price: formatUsd(createdDraft.quote.amountCents) })}
                        </button>
                      )}
                    </>
                  )}
                </div>
              </div>
              {!config?.deployerReady && (
                <p className="text-xs text-amber-300">{t('contracts.deployerNotReady')}</p>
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
              {c.kind === 'waterfall' ? t('contracts.cardBadgeWaterfall') : t('contracts.cardBadgeSplit')}
            </span>
            <span className="rounded-full border border-gray-700 bg-gray-800 px-2 py-0.5 text-[10px] text-gray-300">
              {c.chainLabel}
            </span>
            {roles.isCreator && (
              <span className="rounded-full border border-cyan-800/80 bg-cyan-950/60 px-2 py-0.5 text-[10px] font-medium text-cyan-200">
                {t('contracts.cardBadgeCreator')}
              </span>
            )}
            {c.isPaybackRecipient && (
              <span className="rounded-full border border-amber-700/80 bg-amber-950/60 px-2 py-0.5 text-[10px] font-semibold text-amber-200">
                {t('contracts.sharesPaybackRecipient')}
              </span>
            )}
            {c.mySharePercent && (
              <span className="rounded-full border border-purple-700/80 bg-purple-950/60 px-2 py-0.5 font-mono text-[10px] font-semibold text-purple-200">
                {t('contracts.cardBadgeYourShare', { pct: c.mySharePercent })}
              </span>
            )}
            {c.shareRole && (
              <span className="rounded-full border border-emerald-700/80 bg-emerald-950/60 px-2 py-0.5 text-[10px] font-semibold text-emerald-200">
                {c.shareRole === 'distributor'
                  ? t('contracts.cardBadgeSharedDist')
                  : t('contracts.cardBadgeSharedView')}
              </span>
            )}
            {c.isMutable && (
              <span className="rounded-full border border-amber-700/80 bg-amber-950/60 px-2 py-0.5 text-[10px] font-semibold text-amber-200">
                {t('contracts.cardBadgeMutable')}
              </span>
            )}
            {c.autoDistribute && (
              <span className="rounded-full border border-teal-700/80 bg-teal-950/60 px-2 py-0.5 text-[10px] font-semibold text-teal-200">
                {t('contracts.cardBadgeAuto')}
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-3 text-xs text-gray-400">
            {c.kind === 'waterfall' && c.waterfall && (
              <span className="text-indigo-200">
                {t('contracts.cardPaybackFirst', {
                  amount: c.waterfall.paybackAmountDisplay,
                  token: c.waterfall.paybackTokenSymbol,
                })}
              </span>
            )}
            <span>{t('contracts.cardRecipientsCount', { count: c.recipientsCount })}</span>
            {displayAddr ? (
              <code className="font-mono text-cyan-300">{displayAddr}</code>
            ) : (
              <span>{t('contracts.cardNotDeployed')}</span>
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
              {copiedKey === c.id ? t('contracts.copied') : t('contracts.copy')}
            </button>
          )}
          <Link
            href={`/contracts?id=${c.id}`}
            className="rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-500"
          >
            {t('contracts.open')}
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
            t('contracts.crumbWorkspace'),
            { label: t('contracts.crumbContracts'), onClick: closeNewContractPicker },
            t('contracts.crumbNewContract'),
          ]}
          title={
            activeTab === 'sponsorships'
              ? t('contracts.pickerTitleSponsorships')
              : activeTab === 'vaults'
                ? t('contracts.pickerTitleVaults')
                : t('contracts.pickerTitleContracts')
          }
          subtitle={
            activeTab === 'sponsorships'
              ? t('contracts.pickerSubSponsorships')
              : activeTab === 'vaults'
                ? t('contracts.pickerSubVaults')
                : t('contracts.pickerSubContracts')
          }
        />

        {/* Tabbed Switcher: Splits & Waterfalls | Vaults & Escrows | Sponsorships */}
        <div
          className="inline-flex rounded-md border border-gray-800 p-0.5 text-sm"
          role="tablist"
          aria-label={t('contracts.categoriesAria')}
          onKeyDown={rovingKeys}
        >
          {(
            [
              { key: 'contracts', label: t('contracts.tabSplitsWaterfalls') },
              { key: 'vaults', label: t('contracts.tabVaultsEscrows') },
              { key: 'sponsorships', label: t('contracts.tabSponsorships') },
            ] as const
          ).map((tab, i) => (
            <button
              key={tab.key}
              id={`contracts-tab-${tab.key}`}
              type="button"
              role="tab"
              aria-selected={activeTab === tab.key}
              tabIndex={rovingTabIndex(activeTab === tab.key, i, true)}
              onClick={() => switchTab(tab.key)}
              className={`rounded px-3.5 py-1.5 transition-colors ${
                activeTab === tab.key ? 'bg-white/[0.08] text-white' : 'text-gray-400 hover:text-white'
              }`}
            >
              {tab.label}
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
              {t('contracts.templatesHeading')}
            </h2>
            <div className="mt-3 grid gap-4 md:grid-cols-2 lg:grid-cols-4">
              <div className="flex flex-col justify-between rounded-2xl border border-blue-900/70 bg-gray-900/70 p-5">
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-cyan-800 bg-cyan-950/60 text-cyan-300">
                      <ContractsIcon size={18} />
                    </span>
                    <span className="rounded-full border border-emerald-800 bg-emerald-950/70 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-emerald-300">
                      {t('contracts.tplCutBadge', {
                        price: formatUsd(config?.chains.find((c) => !c.testnet)?.quote.amountCents ?? 900),
                      })}
                    </span>
                  </div>
                  <h3 className="mt-3 text-base font-semibold text-white">{t('contracts.tplImmutableTitle')}</h3>
                  <p className="mt-1.5 text-xs leading-relaxed text-gray-400">{t('contracts.tplImmutableDesc')}</p>
                </div>
                <button
                  type="button"
                  onClick={() => openWizard('split', { mutable: false })}
                  className="mt-4 w-full rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-500"
                >
                  {t('contracts.tplImmutableCta')}
                </button>
              </div>

              <div className="flex flex-col justify-between rounded-2xl border border-amber-900/70 bg-gray-900/70 p-5">
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-amber-800 bg-amber-950/60 text-amber-300">
                      <ContractsIcon size={18} />
                    </span>
                    <span className="rounded-full border border-amber-800 bg-amber-950/70 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-amber-300">
                      {t('contracts.tplMutableBadge')}
                    </span>
                  </div>
                  <h3 className="mt-3 text-base font-semibold text-white">{t('contracts.tplMutableTitle')}</h3>
                  <p className="mt-1.5 text-xs leading-relaxed text-gray-400">{t('contracts.tplMutableDesc')}</p>
                </div>
                <button
                  type="button"
                  onClick={() => openWizard('split', { mutable: true })}
                  className="mt-4 w-full rounded-lg bg-amber-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-amber-500"
                >
                  {t('contracts.tplMutableCta')}
                </button>
              </div>

              <div className="flex flex-col justify-between rounded-2xl border border-indigo-900/70 bg-gray-900/70 p-5">
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-indigo-800 bg-indigo-950/60 text-indigo-300">
                      <ShieldIcon size={18} />
                    </span>
                    <span className="rounded-full border border-emerald-800 bg-emerald-950/70 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-emerald-300">
                      {t('contracts.tplWfBadge')}
                    </span>
                  </div>
                  <h3 className="mt-3 text-base font-semibold text-white">{t('contracts.tplWfTitle')}</h3>
                  <p className="mt-1.5 text-xs leading-relaxed text-gray-400">{t('contracts.tplWfDesc')}</p>
                </div>
                <button
                  type="button"
                  onClick={() => openWizard('waterfall')}
                  className="mt-4 w-full rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-500"
                >
                  {t('contracts.tplWfCta')}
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
                  <h3 className="mt-3 text-base font-semibold text-white">{t('contracts.tplBeatsTitle')}</h3>
                  <p className="mt-1.5 text-xs leading-relaxed text-gray-400">{t('contracts.tplBeatsDesc')}</p>
                </div>
                <Link
                  href="/beats"
                  className="mt-4 block w-full rounded-lg border border-gray-700 bg-gray-800 px-3.5 py-2 text-center text-xs font-semibold text-gray-200 hover:bg-gray-700"
                >
                  {t('contracts.tplBeatsCta')}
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
    { key: 'all', label: t('contracts.filterAll'), count: totalAll },
    { key: 'created', label: t('contracts.filterCreated'), count: totalCreated },
    { key: 'receiving', label: t('contracts.filterReceiving'), count: totalReceiving },
    ...(totalShared > 0 ? [{ key: 'shared' as const, label: t('contracts.filterShared'), count: totalShared }] : []),
  ]

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader
        crumbs={[t('contracts.crumbWorkspace'), t('contracts.crumbContracts')]}
        title={t('contracts.crumbContracts')}
        count={loading ? undefined : String(totalAll)}
        subtitle={t('contracts.hubSubtitle')}
        actions={
          <PrimaryButton type="button" onClick={() => openNewContractPicker('contracts')}>
            <PlusIcon size={16} /> {t('contracts.newContractBtn')}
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
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={t('contracts.filterContractsAria')}>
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
          <p className="text-xs text-gray-400">{t('contracts.linkWalletHint')}</p>
        )}
      </div>

      {/* Unified Splits & Waterfalls */}
      <section aria-labelledby="your-contracts-heading">
        <h2 id="your-contracts-heading" className="sr-only">
          {t('contracts.yourContractsSr')}
        </h2>
        {loading ? (
          <div className="rounded-xl border border-gray-800 bg-gray-900/50 p-6 text-center text-sm text-gray-400">
            {t('contracts.loadingYours')}
          </div>
        ) : visibleContracts.length === 0 && visibleVaults.length === 0 ? (
          <div className="rounded-xl border border-gray-800 bg-gray-900/50 p-6 text-center text-sm text-gray-400">
            {roleFilter === 'all' ? (
              <>
                {t('contracts.emptyAll1')} <strong>{t('contracts.newContractBtn')}</strong> {t('contracts.emptyAll2')}
              </>
            ) : roleFilter === 'receiving' ? (
              <>
                {t('contracts.emptyReceiving')}
                {(list?.knownWallets ?? []).length === 0 ? t('contracts.emptyReceivingHint') : '.'}
              </>
            ) : (
              t('contracts.emptyFilter')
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
            {t('contracts.vaultsSectionHeading', { count: visibleVaults.length })}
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
                      {t(VAULT_KIND_LABEL_KEYS[v.kind])}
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
                      {v.status === 'deployed' ? t('contracts.vaultStatusLive') : t('contracts.vaultStatusDraft')}
                    </span>
                    {isCreator && (
                      <span className="rounded-full border border-cyan-800/80 bg-cyan-950/60 px-2 py-0.5 text-[10px] font-medium text-cyan-200">
                        {t('contracts.cardBadgeCreator')}
                      </span>
                    )}
                    {isRecipient && (
                      <span className="rounded-full border border-purple-700/80 bg-purple-950/60 px-2 py-0.5 text-[10px] font-semibold text-purple-200">
                        {t('contracts.participantBadge')}
                      </span>
                    )}
                  </div>
                  <p className="font-mono text-xs text-gray-400">
                    {v.contractAddress ? v.contractAddress : t('contracts.vaultReadyWallet')}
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
                      {copiedKey === `vault-${v.id}` ? t('contracts.copied') : t('contracts.copy')}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setSelectedVaultId(v.id)}
                    className="rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-500"
                  >
                    {t('contracts.open')}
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

function ContractsPageFallback() {
  const { t } = useI18n()
  return (
    <div className="mx-auto max-w-5xl p-6 text-sm text-gray-400">
      {t('contracts.loadingPage')}
    </div>
  )
}

export default function ContractsPage() {
  return (
    <Suspense fallback={<ContractsPageFallback />}>
      <ContractsContent />
    </Suspense>
  )
}
