import { AR_APPS, downloadUrl, type DownloadsInfo } from '@/lib/downloads'
import { LaunchSignupForm } from './LaunchSignupForm'

const eyebrow = 'text-sm font-medium uppercase tracking-wider text-accent'
const h2 = 'text-3xl font-semibold tracking-tight text-white sm:text-4xl'
const button = 'clip-corner inline-block bg-accent px-6 py-3 font-semibold text-accent-ink hover:bg-accent-hover'
const code = 'rounded bg-gray-800 px-1.5 py-0.5 font-mono text-sm text-gray-200'

/** virvi.io/downloads: Virvi for Creator Hub and Hyperfy, and the AR apps to come. `info` null: versions unknown yet. */
export function DownloadsSections({ info }: { info: DownloadsInfo | null }) {
  const version = (v?: string) => (v ? <p className="mt-3 text-sm text-gray-400">Version {v}</p> : null)
  return (
    <>
      <section className="mx-auto max-w-6xl px-4 pb-8 pt-10 sm:px-6 md:pt-16">
        <p className={eyebrow}>Downloads</p>
        <h1 className="mt-4 max-w-3xl text-4xl font-semibold leading-[1.05] tracking-tight text-white sm:text-6xl">Get Virvi into your world</h1>
        <p className="mt-6 max-w-xl leading-relaxed text-gray-300">
          Drop Virvi into a Decentraland or Hyperfy scene, then run it from the dashboard or in-world. The AR apps are on their way.
        </p>
      </section>

      <section aria-labelledby="dl-creator-hub" className="mx-auto max-w-6xl px-4 py-10 sm:px-6">
        <div className="relative corner-notch rounded-xl border border-blue-700 bg-gradient-to-br from-blue-950 via-gray-900 to-gray-900 p-6 sm:p-10">
          <p className={eyebrow}>Decentraland</p>
          <h2 id="dl-creator-hub" className={`mt-2 ${h2}`}>Decentraland Creator Hub</h2>
          <p className="mt-3 max-w-2xl text-gray-300">
            Virvi Manager is an item you drag into your scene. It runs your scene’s videos, streams, events, giveaways and analytics from Virvi. No terminal needed.
          </p>
          <ol className="mt-6 max-w-2xl list-decimal space-y-2 pl-5 text-gray-300">
            <li>
              Download Virvi Manager and unzip it into Creator Hub’s Custom Items folder: <span className={code}>~/Library/Application Support/creator-hub/Custom Items</span> on a Mac,{' '}
              <span className={code}>%APPDATA%\creator-hub\Custom Items</span> on Windows.
            </li>
            <li>In Creator Hub, open the Custom Items tab and click Refresh.</li>
            <li>Drag Virvi Manager into your scene and preview it. As the scene’s owner, you set it up from the Virvi HUD.</li>
          </ol>
          <div className="mt-8">
            <a href={downloadUrl(info?.virviManager.url ?? '/api/downloads/virvi-manager.zip')} className={button} download>Download Virvi Manager</a>
            {version(info?.virviManager.version)}
          </div>
          <p className="mt-6 max-w-2xl text-sm text-gray-400">
            Scene developer? Run <span className={code}>npm install @virvixr/dcl</span> in your scene folder instead. See{' '}
            <a href="/docs/sdk/decentraland/install/" className="text-blue-400 underline underline-offset-2 hover:text-blue-300">Decentraland Setup</a>.
          </p>
        </div>
      </section>

      <section aria-labelledby="dl-hyperfy" className="mx-auto max-w-6xl px-4 py-10 sm:px-6">
        <div className="rounded-xl border border-gray-800 bg-gray-900 p-6 sm:p-10">
          <p className={eyebrow}>Hyperfy</p>
          <h2 id="dl-hyperfy" className={`mt-2 ${h2}`}>Hyperfy</h2>
          <p className="mt-3 max-w-2xl text-gray-300">The Virvi app shows your Virvi scene in your own Hyperfy world. Download it and drag <span className={code}>virvi.hyp</span> into the world.</p>
          <div className="mt-8">
            <a href={downloadUrl(info?.hyperfyApp.url ?? '/api/hyperfy/app.hyp')} className={button} download>Download the Virvi app</a>
            {version(info?.hyperfyApp.version)}
          </div>
          <p className="mt-6 text-sm text-gray-400">
            See <a href="/docs/sdk/hyperfy/install/" className="text-blue-400 underline underline-offset-2 hover:text-blue-300">Hyperfy Setup</a>.
          </p>
        </div>
      </section>

      <section aria-labelledby="dl-ar" className="mx-auto max-w-6xl px-4 py-10 sm:px-6">
        <p className={eyebrow}>Mixed reality</p>
        <h2 id="dl-ar" className={`mt-2 ${h2}`}>Virvi AR</h2>
        <div className="mt-8 grid gap-5 md:grid-cols-3">
          {AR_APPS.map((a) => (
            <div key={a.id} className="rounded-xl border border-gray-800 bg-gray-900 p-6">
              <h3 className="text-lg font-semibold text-white">{a.name}</h3>
              <p className="mt-2 leading-relaxed text-gray-400">{a.line}</p>
              {a.storeUrl ? (
                <a href={a.storeUrl} className="mt-4 inline-block font-semibold text-accent hover:text-accent-hover">Get it</a>
              ) : (
                <p className="mt-4 text-sm font-medium text-gray-300">Coming soon</p>
              )}
            </div>
          ))}
        </div>
        <div className="mt-8 max-w-2xl">
          <LaunchSignupForm />
        </div>
      </section>
    </>
  )
}
