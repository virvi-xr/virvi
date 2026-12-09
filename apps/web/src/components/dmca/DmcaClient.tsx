'use client'
import { useEffect, useState } from 'react'
import { useApi } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { useI18n } from '@/lib/i18n/context'
import {
  DEFAULT_DMCA_POLICY,
  parseInfringingUrls,
  type DmcaPolicyInfo,
  type MyDmcaNotice,
} from '@/lib/dmca'

const link = 'text-blue-400 underline underline-offset-2 hover:text-blue-300'
const fieldClass = 'mt-1 w-full rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-sm text-white outline-none focus:border-blue-400'

export default function DmcaClient() {
  const { t } = useI18n()
  const api = useApi()
  const { user } = useAuth()
  const [policy, setPolicy] = useState<DmcaPolicyInfo>(DEFAULT_DMCA_POLICY)
  const [myNotices, setMyNotices] = useState<{ activeStrikes: number; strikeThreshold: number; notices: MyDmcaNotice[] } | null>(null)

  // Takedown form state (§ 512(c)(3))
  const [claimantName, setClaimantName] = useState('')
  const [claimantOrganization, setClaimantOrganization] = useState('')
  const [claimantEmail, setClaimantEmail] = useState('')
  const [claimantPhone, setClaimantPhone] = useState('')
  const [claimantAddress, setClaimantAddress] = useState('')
  const [workDescription, setWorkDescription] = useState('')
  const [workUrl, setWorkUrl] = useState('')
  const [infringingUrlsRaw, setInfringingUrlsRaw] = useState('')
  const [goodFaithConfirmed, setGoodFaithConfirmed] = useState(false)
  const [perjuryConfirmed, setPerjuryConfirmed] = useState(false)
  const [signature, setSignature] = useState('')
  const [submittingNotice, setSubmittingNotice] = useState(false)
  const [noticeError, setNoticeError] = useState<string | null>(null)
  const [noticeReceipt, setNoticeReceipt] = useState<{ caseNumber: string } | null>(null)

  // Counter-notice form state (§ 512(g)(3))
  const [caseNumber, setCaseNumber] = useState('')
  const [respondentName, setRespondentName] = useState('')
  const [respondentEmail, setRespondentEmail] = useState('')
  const [respondentPhone, setRespondentPhone] = useState('')
  const [respondentAddress, setRespondentAddress] = useState('')
  const [removedMaterialDescription, setRemovedMaterialDescription] = useState('')
  const [goodFaithStatement, setGoodFaithStatement] = useState('')
  const [counterPerjuryConfirmed, setCounterPerjuryConfirmed] = useState(false)
  const [jurisdictionConsent, setJurisdictionConsent] = useState(false)
  const [counterSignature, setCounterSignature] = useState('')
  const [submittingCounter, setSubmittingCounter] = useState(false)
  const [counterError, setCounterError] = useState<string | null>(null)
  const [counterReceipt, setCounterReceipt] = useState<{ caseNumber: string } | null>(null)

  const localizedDmcaStatus = (status: string): string => {
    switch (status) {
      case 'open': return t('dmca.statusOpen')
      case 'upheld': return t('dmca.statusUpheld')
      case 'dismissed': return t('dmca.statusDismissed')
      case 'counter_noticed': return t('dmca.statusCounterNoticed')
      case 'restored': return t('dmca.statusRestored')
      case 'pending': return t('dmca.statusPending')
      case 'forwarded': return t('dmca.statusForwarded')
      case 'rejected': return t('dmca.statusRejected')
      default: return status
    }
  }

  const localizedStrikeSummary = (activeStrikes: number, threshold = 3): string => {
    if (activeStrikes <= 0) return t('dmca.strikesNone')
    if (activeStrikes >= threshold) return t('dmca.strikesReached', { active: activeStrikes, threshold })
    return activeStrikes === 1
      ? t('dmca.strikesOne', { active: activeStrikes, threshold })
      : t('dmca.strikesMany', { active: activeStrikes, threshold })
  }

  useEffect(() => {
    api.getDmcaPolicy().then((r) => setPolicy(r.policy)).catch(() => {})
  }, [api])

  useEffect(() => {
    if (!user || user.trial) {
      setMyNotices(null)
      return
    }
    api.getMyDmcaNotices().then(setMyNotices).catch(() => setMyNotices(null))
  }, [api, user])

  const submitNotice = async (e: React.FormEvent) => {
    e.preventDefault()
    setNoticeError(null)
    setNoticeReceipt(null)
    const infringingUrls = parseInfringingUrls(infringingUrlsRaw)
    if (infringingUrls.length === 0) {
      setNoticeError(t('dmca.errNeedUrl'))
      return
    }
    setSubmittingNotice(true)
    try {
      const res = await api.submitDmcaNotice({
        claimantName,
        claimantOrganization: claimantOrganization || undefined,
        claimantEmail,
        claimantPhone: claimantPhone || undefined,
        claimantAddress,
        workDescription,
        workUrl: workUrl || undefined,
        infringingUrls,
        goodFaithConfirmed,
        perjuryConfirmed,
        signature,
      })
      setNoticeReceipt({ caseNumber: res.notice.caseNumber })
      setWorkDescription('')
      setWorkUrl('')
      setInfringingUrlsRaw('')
      setGoodFaithConfirmed(false)
      setPerjuryConfirmed(false)
      setSignature('')
    } catch (err: any) {
      setNoticeError(err?.body?.message ?? err?.message ?? t('dmca.errSubmitNotice'))
    } finally {
      setSubmittingNotice(false)
    }
  }

  const submitCounter = async (e: React.FormEvent) => {
    e.preventDefault()
    setCounterError(null)
    setCounterReceipt(null)
    setSubmittingCounter(true)
    try {
      const res = await api.submitDmcaCounterNotice({
        caseNumber,
        respondentName,
        respondentEmail,
        respondentPhone: respondentPhone || undefined,
        respondentAddress,
        removedMaterialDescription,
        goodFaithStatement,
        perjuryConfirmed: counterPerjuryConfirmed,
        jurisdictionConsent,
        signature: counterSignature,
      })
      setCounterReceipt({ caseNumber: res.counterNotice.caseNumber })
      setRemovedMaterialDescription('')
      setGoodFaithStatement('')
      setCounterPerjuryConfirmed(false)
      setJurisdictionConsent(false)
      setCounterSignature('')
      if (user && !user.trial) {
        api.getMyDmcaNotices().then(setMyNotices).catch(() => {})
      }
    } catch (err: any) {
      setCounterError(err?.body?.message ?? err?.message ?? t('dmca.errSubmitCounter'))
    } finally {
      setSubmittingCounter(false)
    }
  }

  return (
    <article className="mx-auto max-w-3xl text-gray-300">
      <a href="/" className="text-sm text-gray-400 hover:text-white">{t('dmca.back')}</a>
      <h1 className="mt-6 text-3xl font-semibold tracking-tight text-white">{t('dmca.title')}</h1>
      <p className="mt-2 text-sm text-gray-400">
        {t('dmca.introBefore')}
        <a href="/terms/" className={link}>{t('dmca.termsLink')}</a>
        {t('dmca.introAnd')}
        <a href="/privacy/" className={link}>{t('dmca.privacyLink')}</a>.
      </p>

      <div className="mt-8 space-y-10">
      {/* Designated Copyright Agent */}
      <section aria-labelledby="dmca-agent-heading" className="rounded-lg border border-gray-800 bg-gray-900 p-5">
        <h2 id="dmca-agent-heading" className="text-lg font-semibold text-white">{t('dmca.agentTitle')}</h2>
        <p className="mt-2 text-sm text-gray-300">
          {t('dmca.agentLead')}
        </p>
        <dl className="mt-3 space-y-1 text-sm text-gray-200">
          <div><dt className="inline text-gray-400">{t('dmca.agentLabel')}</dt><dd className="inline">{policy.agentName}, {policy.organization}</dd></div>
          <div><dt className="inline text-gray-400">{t('dmca.emailLabel')}</dt><dd className="inline"><a href={`mailto:${policy.email}`} className={link}>{policy.email}</a></dd></div>
          {policy.phone && <div><dt className="inline text-gray-400">{t('dmca.phoneLabel')}</dt><dd className="inline">{policy.phone}</dd></div>}
          <div><dt className="inline text-gray-400">{t('dmca.mailLabel')}</dt><dd className="inline">{policy.address}</dd></div>
          {policy.registrationNumber && (
            <div><dt className="inline text-gray-400">{t('dmca.regLabel')}</dt><dd className="inline">{policy.registrationNumber}</dd></div>
          )}
        </dl>
      </section>

      {/* Repeat-Infringer Policy */}
      <section aria-labelledby="repeat-infringer-heading" className="rounded-lg border border-gray-800 bg-gray-900 p-5">
        <h2 id="repeat-infringer-heading" className="text-lg font-semibold text-white">{t('dmca.repeatTitle')}</h2>
        <p className="mt-2 text-sm text-gray-300 leading-relaxed">
          {t('dmca.repeatBefore')}
          <strong>{t('dmca.repeatStrong', { count: policy.strikeThreshold })}</strong>
          {t('dmca.repeatAfter')}
        </p>
      </section>

      {/* Signed-in user's DMCA status & notices */}
      {myNotices && (
        <section aria-labelledby="my-dmca-heading" className="rounded-lg border border-gray-800 bg-gray-900 p-5">
          <h2 id="my-dmca-heading" className="text-lg font-semibold text-white">{t('dmca.standingTitle')}</h2>
          <p className="mt-1 text-sm text-gray-300">{localizedStrikeSummary(myNotices.activeStrikes, myNotices.strikeThreshold)}</p>
          {myNotices.notices.length > 0 && (
            <ul className="mt-3 space-y-2 text-sm">
              {myNotices.notices.map((n) => (
                <li key={n.id} className="rounded-md border border-gray-800 bg-gray-950 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono text-white">{n.caseNumber}</span>
                    <span className="text-xs text-gray-400">{localizedDmcaStatus(n.status)}</span>
                  </div>
                  {n.status === 'upheld' && (
                    <button
                      type="button"
                      onClick={() => {
                        setCaseNumber(n.caseNumber)
                        document.getElementById('counter-notice')?.scrollIntoView({ behavior: 'smooth' })
                      }}
                      className="mt-2 rounded-md border border-gray-700 px-3 py-1 text-xs text-gray-200 hover:border-gray-500 hover:text-white"
                    >
                      {t('dmca.fileCounterFor', { caseNumber: n.caseNumber })}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {/* Takedown Request Form (§ 512(c)(3)) */}
      <section id="takedown" aria-labelledby="takedown-heading" className="rounded-lg border border-gray-800 bg-gray-900 p-5">
        <h2 id="takedown-heading" className="text-lg font-semibold text-white">{t('dmca.takedownTitle')}</h2>
        <p className="mt-1 text-sm text-gray-400">
          {t('dmca.takedownLead')}
        </p>

        {noticeReceipt && (
          <div role="status" className="mt-4 rounded-md border border-emerald-700 bg-emerald-950/50 p-4 text-sm text-emerald-100">
            <p className="font-medium">{t('dmca.noticeReceived')}<span className="font-mono">{noticeReceipt.caseNumber}</span></p>
            <p className="mt-1 text-emerald-200/80">{t('dmca.noticeReceivedSub')}</p>
          </div>
        )}
        {noticeError && <p role="alert" className="mt-4 text-sm text-red-300">{noticeError}</p>}

        <form onSubmit={submitNotice} className="mt-4 space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="dmca-claimant-name" className="block text-xs text-gray-300">{t('dmca.fieldFullName')}</label>
              <input id="dmca-claimant-name" required value={claimantName} onChange={(e) => setClaimantName(e.target.value)} className={fieldClass} />
            </div>
            <div>
              <label htmlFor="dmca-claimant-org" className="block text-xs text-gray-300">{t('dmca.fieldOrg')}</label>
              <input id="dmca-claimant-org" value={claimantOrganization} onChange={(e) => setClaimantOrganization(e.target.value)} className={fieldClass} />
            </div>
            <div>
              <label htmlFor="dmca-claimant-email" className="block text-xs text-gray-300">{t('dmca.fieldEmail')}</label>
              <input id="dmca-claimant-email" type="email" required value={claimantEmail} onChange={(e) => setClaimantEmail(e.target.value)} className={fieldClass} />
            </div>
            <div>
              <label htmlFor="dmca-claimant-phone" className="block text-xs text-gray-300">{t('dmca.fieldPhone')}</label>
              <input id="dmca-claimant-phone" type="tel" value={claimantPhone} onChange={(e) => setClaimantPhone(e.target.value)} className={fieldClass} />
            </div>
          </div>

          <div>
            <label htmlFor="dmca-claimant-address" className="block text-xs text-gray-300">{t('dmca.fieldAddress')}</label>
            <input id="dmca-claimant-address" required value={claimantAddress} onChange={(e) => setClaimantAddress(e.target.value)} placeholder={t('dmca.fieldAddressPlaceholder')} className={fieldClass} />
          </div>

          <div>
            <label htmlFor="dmca-work-desc" className="block text-xs text-gray-300">{t('dmca.fieldWorkDesc')}</label>
            <textarea id="dmca-work-desc" required rows={3} value={workDescription} onChange={(e) => setWorkDescription(e.target.value)} className={fieldClass} />
          </div>

          <div>
            <label htmlFor="dmca-work-url" className="block text-xs text-gray-300">{t('dmca.fieldWorkUrl')}</label>
            <input id="dmca-work-url" type="url" value={workUrl} onChange={(e) => setWorkUrl(e.target.value)} placeholder="https://..." className={fieldClass} />
          </div>

          <div>
            <label htmlFor="dmca-infringing-urls" className="block text-xs text-gray-300">{t('dmca.fieldInfringingUrls')}</label>
            <textarea id="dmca-infringing-urls" required rows={3} value={infringingUrlsRaw} onChange={(e) => setInfringingUrlsRaw(e.target.value)} placeholder="https://virvi.io/..." className={fieldClass} />
          </div>

          <div className="space-y-2 text-sm text-gray-300">
            <label className="flex items-start gap-2">
              <input type="checkbox" checked={goodFaithConfirmed} onChange={(e) => setGoodFaithConfirmed(e.target.checked)} className="mt-1" />
              <span>{t('dmca.checkGoodFaith')}</span>
            </label>
            <label className="flex items-start gap-2">
              <input type="checkbox" checked={perjuryConfirmed} onChange={(e) => setPerjuryConfirmed(e.target.checked)} className="mt-1" />
              <span>{t('dmca.checkPerjury')}</span>
            </label>
          </div>

          <div>
            <label htmlFor="dmca-signature" className="block text-xs text-gray-300">{t('dmca.fieldSignature')}</label>
            <input id="dmca-signature" required value={signature} onChange={(e) => setSignature(e.target.value)} className={fieldClass} />
          </div>

          <button type="submit" disabled={submittingNotice} className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50">
            {submittingNotice ? t('dmca.submitting') : t('dmca.submitNoticeBtn')}
          </button>
        </form>
      </section>

      {/* Counter-Notice Form (§ 512(g)(3)) */}
      <section id="counter-notice" aria-labelledby="counter-notice-heading" className="rounded-lg border border-gray-800 bg-gray-900 p-5">
        <h2 id="counter-notice-heading" className="text-lg font-semibold text-white">{t('dmca.counterTitle')}</h2>
        <p className="mt-1 text-sm text-gray-400">
          {t('dmca.counterLead', { days: policy.counterRestoreDays })}
        </p>

        {!user || user.trial ? (
          <p className="mt-4 text-sm text-gray-300">
            <a href="/signin/?next=/dmca/#counter-notice" className={link}>{t('dmca.counterSignInLink')}</a>
            {t('dmca.counterSignInAfter')}
          </p>
        ) : (
          <>
            {counterReceipt && (
              <div role="status" className="mt-4 rounded-md border border-emerald-700 bg-emerald-950/50 p-4 text-sm text-emerald-100">
                <p className="font-medium">{t('dmca.counterReceived')}<span className="font-mono">{counterReceipt.caseNumber}</span></p>
                <p className="mt-1 text-emerald-200/80">{t('dmca.counterReceivedSub')}</p>
              </div>
            )}
            {counterError && <p role="alert" className="mt-4 text-sm text-red-300">{counterError}</p>}

            <form onSubmit={submitCounter} className="mt-4 space-y-4">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="dmca-counter-case" className="block text-xs text-gray-300">{t('dmca.fieldCaseNumber')}</label>
                  <input id="dmca-counter-case" required value={caseNumber} onChange={(e) => setCaseNumber(e.target.value)} placeholder="DMCA-2026-XXXXXX" className={fieldClass} />
                </div>
                <div>
                  <label htmlFor="dmca-resp-name" className="block text-xs text-gray-300">{t('dmca.fieldFullName')}</label>
                  <input id="dmca-resp-name" required value={respondentName} onChange={(e) => setRespondentName(e.target.value)} className={fieldClass} />
                </div>
                <div>
                  <label htmlFor="dmca-resp-email" className="block text-xs text-gray-300">{t('dmca.fieldEmail')}</label>
                  <input id="dmca-resp-email" type="email" required value={respondentEmail} onChange={(e) => setRespondentEmail(e.target.value)} className={fieldClass} />
                </div>
                <div>
                  <label htmlFor="dmca-resp-phone" className="block text-xs text-gray-300">{t('dmca.fieldPhone')}</label>
                  <input id="dmca-resp-phone" type="tel" value={respondentPhone} onChange={(e) => setRespondentPhone(e.target.value)} className={fieldClass} />
                </div>
              </div>

              <div>
                <label htmlFor="dmca-resp-address" className="block text-xs text-gray-300">{t('dmca.fieldAddress')}</label>
                <input id="dmca-resp-address" required value={respondentAddress} onChange={(e) => setRespondentAddress(e.target.value)} placeholder={t('dmca.fieldAddressPlaceholder')} className={fieldClass} />
              </div>

              <div>
                <label htmlFor="dmca-removed-desc" className="block text-xs text-gray-300">{t('dmca.fieldRemovedDesc')}</label>
                <textarea id="dmca-removed-desc" required rows={2} value={removedMaterialDescription} onChange={(e) => setRemovedMaterialDescription(e.target.value)} className={fieldClass} />
              </div>

              <div>
                <label htmlFor="dmca-counter-reason" className="block text-xs text-gray-300">{t('dmca.fieldCounterReason')}</label>
                <textarea id="dmca-counter-reason" required rows={3} value={goodFaithStatement} onChange={(e) => setGoodFaithStatement(e.target.value)} className={fieldClass} />
              </div>

              <div className="space-y-2 text-sm text-gray-300">
                <label className="flex items-start gap-2">
                  <input type="checkbox" checked={counterPerjuryConfirmed} onChange={(e) => setCounterPerjuryConfirmed(e.target.checked)} className="mt-1" />
                  <span>{t('dmca.checkCounterPerjury')}</span>
                </label>
                <label className="flex items-start gap-2">
                  <input type="checkbox" checked={jurisdictionConsent} onChange={(e) => setJurisdictionConsent(e.target.checked)} className="mt-1" />
                  <span>{t('dmca.checkJurisdiction')}</span>
                </label>
              </div>

              <div>
                <label htmlFor="dmca-counter-sig" className="block text-xs text-gray-300">{t('dmca.fieldSignature')}</label>
                <input id="dmca-counter-sig" required value={counterSignature} onChange={(e) => setCounterSignature(e.target.value)} className={fieldClass} />
              </div>

              <button type="submit" disabled={submittingCounter} className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50">
                {submittingCounter ? t('dmca.submitting') : t('dmca.submitCounterBtn')}
              </button>
            </form>
          </>
        )}
      </section>
      </div>
    </article>
  )
}
