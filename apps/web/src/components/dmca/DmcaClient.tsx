'use client'
import { useEffect, useState } from 'react'
import { useApi } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import {
  DEFAULT_DMCA_POLICY,
  dmcaStatusLabel,
  parseInfringingUrls,
  strikeSummary,
  type DmcaPolicyInfo,
  type MyDmcaNotice,
} from '@/lib/dmca'

const link = 'text-blue-400 underline underline-offset-2 hover:text-blue-300'
const fieldClass = 'mt-1 w-full rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-sm text-white outline-none focus:border-blue-400'

export default function DmcaClient() {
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
      setNoticeError('Enter at least one allegedly infringing URL on Virvi.')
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
      setNoticeError(err?.body?.message ?? err?.message ?? 'Could not submit DMCA notice. Check all required fields.')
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
      setCounterError(err?.body?.message ?? err?.message ?? 'Could not submit counter-notice.')
    } finally {
      setSubmittingCounter(false)
    }
  }

  return (
    <div className="space-y-10">
      {/* Designated Copyright Agent */}
      <section aria-labelledby="dmca-agent-heading" className="rounded-lg border border-gray-800 bg-gray-900 p-5">
        <h2 id="dmca-agent-heading" className="text-lg font-semibold text-white">Designated DMCA Copyright Agent</h2>
        <p className="mt-2 text-sm text-gray-300">
          Written takedown notices and counter-notices under 17 U.S.C. § 512 may be submitted using the forms below or sent directly to Virvi&apos;s Designated Copyright Agent:
        </p>
        <dl className="mt-3 space-y-1 text-sm text-gray-200">
          <div><dt className="inline text-gray-400">Agent: </dt><dd className="inline">{policy.agentName}, {policy.organization}</dd></div>
          <div><dt className="inline text-gray-400">Email: </dt><dd className="inline"><a href={`mailto:${policy.email}`} className={link}>{policy.email}</a></dd></div>
          {policy.phone && <div><dt className="inline text-gray-400">Phone: </dt><dd className="inline">{policy.phone}</dd></div>}
          <div><dt className="inline text-gray-400">Mail: </dt><dd className="inline">{policy.address}</dd></div>
          {policy.registrationNumber && (
            <div><dt className="inline text-gray-400">US Copyright Office Registration: </dt><dd className="inline">{policy.registrationNumber}</dd></div>
          )}
        </dl>
      </section>

      {/* Repeat-Infringer Policy */}
      <section aria-labelledby="repeat-infringer-heading" className="rounded-lg border border-gray-800 bg-gray-900 p-5">
        <h2 id="repeat-infringer-heading" className="text-lg font-semibold text-white">Repeat-Infringer Policy</h2>
        <p className="mt-2 text-sm text-gray-300 leading-relaxed">
          In accordance with 17 U.S.C. § 512(i), Virvi maintains a repeat-infringer policy. Each upheld DMCA takedown notice linked to an account records one active copyright strike. Accounts that accumulate <strong>{policy.strikeThreshold} active strikes</strong> are automatically suspended. If content is restored following a valid counter-notice or withdrawal by the claimant, the corresponding strike is cleared.
        </p>
      </section>

      {/* Signed-in user's DMCA status & notices */}
      {myNotices && (
        <section aria-labelledby="my-dmca-heading" className="rounded-lg border border-gray-800 bg-gray-900 p-5">
          <h2 id="my-dmca-heading" className="text-lg font-semibold text-white">Your Account Copyright Standing</h2>
          <p className="mt-1 text-sm text-gray-300">{strikeSummary(myNotices.activeStrikes, myNotices.strikeThreshold)}</p>
          {myNotices.notices.length > 0 && (
            <ul className="mt-3 space-y-2 text-sm">
              {myNotices.notices.map((n) => (
                <li key={n.id} className="rounded-md border border-gray-800 bg-gray-950 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono text-white">{n.caseNumber}</span>
                    <span className="text-xs text-gray-400">{dmcaStatusLabel(n.status)}</span>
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
                      File counter-notice for {n.caseNumber}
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
        <h2 id="takedown-heading" className="text-lg font-semibold text-white">File a DMCA Takedown Notice</h2>
        <p className="mt-1 text-sm text-gray-400">
          Complete all required fields below under 17 U.S.C. § 512(c)(3). Knowingly making a material misrepresentation may expose you to liability for damages under 17 U.S.C. § 512(f).
        </p>

        {noticeReceipt && (
          <div role="status" className="mt-4 rounded-md border border-emerald-700 bg-emerald-950/50 p-4 text-sm text-emerald-100">
            <p className="font-medium">DMCA notice received — Case <span className="font-mono">{noticeReceipt.caseNumber}</span></p>
            <p className="mt-1 text-emerald-200/80">Our moderation team will review your notice promptly and follow up by email.</p>
          </div>
        )}
        {noticeError && <p role="alert" className="mt-4 text-sm text-red-300">{noticeError}</p>}

        <form onSubmit={submitNotice} className="mt-4 space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="dmca-claimant-name" className="block text-xs text-gray-300">Full legal name *</label>
              <input id="dmca-claimant-name" required value={claimantName} onChange={(e) => setClaimantName(e.target.value)} className={fieldClass} />
            </div>
            <div>
              <label htmlFor="dmca-claimant-org" className="block text-xs text-gray-300">Organization or rights holder (optional)</label>
              <input id="dmca-claimant-org" value={claimantOrganization} onChange={(e) => setClaimantOrganization(e.target.value)} className={fieldClass} />
            </div>
            <div>
              <label htmlFor="dmca-claimant-email" className="block text-xs text-gray-300">Email address *</label>
              <input id="dmca-claimant-email" type="email" required value={claimantEmail} onChange={(e) => setClaimantEmail(e.target.value)} className={fieldClass} />
            </div>
            <div>
              <label htmlFor="dmca-claimant-phone" className="block text-xs text-gray-300">Phone number (optional)</label>
              <input id="dmca-claimant-phone" type="tel" value={claimantPhone} onChange={(e) => setClaimantPhone(e.target.value)} className={fieldClass} />
            </div>
          </div>

          <div>
            <label htmlFor="dmca-claimant-address" className="block text-xs text-gray-300">Physical mailing address *</label>
            <input id="dmca-claimant-address" required value={claimantAddress} onChange={(e) => setClaimantAddress(e.target.value)} placeholder="Street, City, State/Province, Postal Code, Country" className={fieldClass} />
          </div>

          <div>
            <label htmlFor="dmca-work-desc" className="block text-xs text-gray-300">Description of the copyrighted work claimed to be infringed *</label>
            <textarea id="dmca-work-desc" required rows={3} value={workDescription} onChange={(e) => setWorkDescription(e.target.value)} className={fieldClass} />
          </div>

          <div>
            <label htmlFor="dmca-work-url" className="block text-xs text-gray-300">URL of the original copyrighted work (optional)</label>
            <input id="dmca-work-url" type="url" value={workUrl} onChange={(e) => setWorkUrl(e.target.value)} placeholder="https://..." className={fieldClass} />
          </div>

          <div>
            <label htmlFor="dmca-infringing-urls" className="block text-xs text-gray-300">Allegedly infringing URL(s) on Virvi (one per line, up to 20) *</label>
            <textarea id="dmca-infringing-urls" required rows={3} value={infringingUrlsRaw} onChange={(e) => setInfringingUrlsRaw(e.target.value)} placeholder="https://virvi.io/..." className={fieldClass} />
          </div>

          <div className="space-y-2 text-sm text-gray-300">
            <label className="flex items-start gap-2">
              <input type="checkbox" checked={goodFaithConfirmed} onChange={(e) => setGoodFaithConfirmed(e.target.checked)} className="mt-1" />
              <span>I have a good-faith belief that use of the material in the manner complained of is not authorized by the copyright owner, its agent, or the law.</span>
            </label>
            <label className="flex items-start gap-2">
              <input type="checkbox" checked={perjuryConfirmed} onChange={(e) => setPerjuryConfirmed(e.target.checked)} className="mt-1" />
              <span>I swear, under penalty of perjury, that the information in this notice is accurate and that I am the copyright owner or authorized to act on behalf of the owner of an exclusive right that is allegedly infringed.</span>
            </label>
          </div>

          <div>
            <label htmlFor="dmca-signature" className="block text-xs text-gray-300">Electronic signature (type your full legal name) *</label>
            <input id="dmca-signature" required value={signature} onChange={(e) => setSignature(e.target.value)} className={fieldClass} />
          </div>

          <button type="submit" disabled={submittingNotice} className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50">
            {submittingNotice ? 'Submitting…' : 'Submit DMCA Takedown Notice'}
          </button>
        </form>
      </section>

      {/* Counter-Notice Form (§ 512(g)(3)) */}
      <section id="counter-notice" aria-labelledby="counter-notice-heading" className="rounded-lg border border-gray-800 bg-gray-900 p-5">
        <h2 id="counter-notice-heading" className="text-lg font-semibold text-white">File a DMCA Counter-Notice</h2>
        <p className="mt-1 text-sm text-gray-400">
          If your content was removed under a DMCA notice and you believe it was removed by mistake or misidentification, sign in to your affected Virvi account and submit a statutory counter-notice under 17 U.S.C. § 512(g)(3). Once forwarded to the original claimant, content is eligible for restoration after {policy.counterRestoreDays} days unless the claimant notifies us of a court action.
        </p>

        {!user || user.trial ? (
          <p className="mt-4 text-sm text-gray-300">
            <a href="/signin/?next=/dmca/#counter-notice" className={link}>Sign in to your Virvi account</a> to file a counter-notice for a removal on your account.
          </p>
        ) : (
          <>
            {counterReceipt && (
              <div role="status" className="mt-4 rounded-md border border-emerald-700 bg-emerald-950/50 p-4 text-sm text-emerald-100">
                <p className="font-medium">Counter-notice received for Case <span className="font-mono">{counterReceipt.caseNumber}</span></p>
                <p className="mt-1 text-emerald-200/80">Our team will review it and forward a copy to the original claimant.</p>
              </div>
            )}
            {counterError && <p role="alert" className="mt-4 text-sm text-red-300">{counterError}</p>}

            <form onSubmit={submitCounter} className="mt-4 space-y-4">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="dmca-counter-case" className="block text-xs text-gray-300">DMCA Case Number *</label>
                  <input id="dmca-counter-case" required value={caseNumber} onChange={(e) => setCaseNumber(e.target.value)} placeholder="DMCA-2026-XXXXXX" className={fieldClass} />
                </div>
                <div>
                  <label htmlFor="dmca-resp-name" className="block text-xs text-gray-300">Full legal name *</label>
                  <input id="dmca-resp-name" required value={respondentName} onChange={(e) => setRespondentName(e.target.value)} className={fieldClass} />
                </div>
                <div>
                  <label htmlFor="dmca-resp-email" className="block text-xs text-gray-300">Email address *</label>
                  <input id="dmca-resp-email" type="email" required value={respondentEmail} onChange={(e) => setRespondentEmail(e.target.value)} className={fieldClass} />
                </div>
                <div>
                  <label htmlFor="dmca-resp-phone" className="block text-xs text-gray-300">Phone number (optional)</label>
                  <input id="dmca-resp-phone" type="tel" value={respondentPhone} onChange={(e) => setRespondentPhone(e.target.value)} className={fieldClass} />
                </div>
              </div>

              <div>
                <label htmlFor="dmca-resp-address" className="block text-xs text-gray-300">Physical mailing address *</label>
                <input id="dmca-resp-address" required value={respondentAddress} onChange={(e) => setRespondentAddress(e.target.value)} placeholder="Street, City, State/Province, Postal Code, Country" className={fieldClass} />
              </div>

              <div>
                <label htmlFor="dmca-removed-desc" className="block text-xs text-gray-300">Identification of removed material and where it appeared *</label>
                <textarea id="dmca-removed-desc" required rows={2} value={removedMaterialDescription} onChange={(e) => setRemovedMaterialDescription(e.target.value)} className={fieldClass} />
              </div>

              <div>
                <label htmlFor="dmca-counter-reason" className="block text-xs text-gray-300">Why you believe the removal was a mistake or misidentification *</label>
                <textarea id="dmca-counter-reason" required rows={3} value={goodFaithStatement} onChange={(e) => setGoodFaithStatement(e.target.value)} className={fieldClass} />
              </div>

              <div className="space-y-2 text-sm text-gray-300">
                <label className="flex items-start gap-2">
                  <input type="checkbox" checked={counterPerjuryConfirmed} onChange={(e) => setCounterPerjuryConfirmed(e.target.checked)} className="mt-1" />
                  <span>I swear, under penalty of perjury, that I have a good-faith belief that the material was removed or disabled as a result of mistake or misidentification.</span>
                </label>
                <label className="flex items-start gap-2">
                  <input type="checkbox" checked={jurisdictionConsent} onChange={(e) => setJurisdictionConsent(e.target.checked)} className="mt-1" />
                  <span>I consent to the jurisdiction of the Federal District Court for the judicial district in which my address is located (or the Middle District of Florida if outside the United States), and I will accept service of process from the person who provided the original notification or their agent.</span>
                </label>
              </div>

              <div>
                <label htmlFor="dmca-counter-sig" className="block text-xs text-gray-300">Electronic signature (type your full legal name) *</label>
                <input id="dmca-counter-sig" required value={counterSignature} onChange={(e) => setCounterSignature(e.target.value)} className={fieldClass} />
              </div>

              <button type="submit" disabled={submittingCounter} className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50">
                {submittingCounter ? 'Submitting…' : 'Submit Counter-Notice'}
              </button>
            </form>
          </>
        )}
      </section>
    </div>
  )
}
