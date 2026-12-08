import type { Metadata } from 'next'
import { BEAT_AUTO_CLAIM_CONSENT, beatAppConsentText, beatClaimsPerNetworkText, beatCodeConsentText, beatConsentText } from '@virvixr/shared'
import { LegalLocaleBanner } from '@/components/LegalLocaleBanner'

export const metadata: Metadata = {
  title: 'Privacy',
  description: 'What Virvi collects in Decentraland scenes and the choices you have, for BEATs, in error reports, from the advertiser early-access form and from Summit sign-ups, how to export or remove it, and the services that process it.',
}

// Keep in step with apps/docs/src/content/docs/privacy.md
export default function PrivacyPage() {
  return (
    <main className="min-h-screen bg-gray-950 px-4 py-12 sm:px-6">
      <article className="mx-auto max-w-2xl text-gray-300 [&_h2]:mb-3 [&_h2]:mt-10 [&_h2]:text-xl [&_h2]:font-semibold [&_h2]:text-white [&_li]:mt-2 [&_p]:leading-relaxed">
        <a href="/" className="text-sm text-gray-400 hover:text-white">← Back to Virvi</a>
        <h1 className="mt-6 text-3xl font-semibold tracking-tight text-white">Privacy and visitor data</h1>
        <LegalLocaleBanner page="privacy" />

        <h2 id="cookies">Cookies and browser storage</h2>
        <p>
          Virvi does not use third-party advertising trackers or cross-site tracking cookies. Your browser stores only strictly necessary
          session and language settings so sign-in and your preferred interface language work reliably, plus optional browser error
          diagnostics if you opt in. You can update your choice anytime under Privacy in Settings or by clearing site data in your browser.
        </p>

        <h2 id="age-policy">Age policy and minors</h2>
        <p>
          Virvi accounts, Design Studio, and payment features are intended strictly for adults aged 18 or older (or the age of majority
          where you live if higher), as stated in our <a href="/terms/" className="text-blue-400 underline underline-offset-2 hover:text-blue-300">Terms of Service</a>.
          We do not knowingly collect personal information from anyone under 18. If you believe a minor has submitted personal information
          to Virvi, contact <a href="mailto:support@virvi.io" className="text-blue-400 underline underline-offset-2 hover:text-blue-300">support@virvi.io</a> and
          we will promptly delete it.
        </p>

        <h2>What is collected</h2>
        <p>
          When a scene uses Virvi, and you accept its notice (below), the scene sends pseudonymous usage events to Virvi while you're inside its
          parcels: when you arrive and leave, where you walk (sampled every few seconds), what you click or hover, videos you play, emotes, and
          camera mode.
        </p>

        <h2>How you're identified</h2>
        <ul className="list-disc pl-5">
          <li>
            By default Virvi stores a <strong>per-scene pseudonym</strong>: a keyed hash of your wallet (or guest id). It can't be linked across
            scenes and it isn't your wallet address.
          </li>
          <li>
            <strong>Display names and wallet addresses are only stored</strong> if the scene owner turns on wallet visibility. When they do, the
            scene shows a notice when you enter, and only data collected after that notice includes your wallet and name.
          </li>
          <li>
            <strong>IP addresses are never stored.</strong> Virvi uses them briefly to limit abuse and to look up your country, then discards them.
          </li>
        </ul>

        <h2>Your choices</h2>
        <ul className="list-disc pl-5">
          <li>
            <strong>In scenes:</strong> the first time you enter a Virvi scene, a small notice asks whether Virvi may record how you use it.
            Until you choose, nothing is sent. If you decline, nothing is recorded for the rest of your visit, including which ads you saw and
            your wallet and name in a scene that has wallet visibility on. Ads still show; they just aren&apos;t counted for you. Raffles, BEATs and giveaways still work, under their own agreements. One choice covers every
            Virvi scene, and you&apos;re asked again only when the notice changes. To change your mind, press Privacy at the bottom right of
            the screen. Scenes that haven&apos;t been updated since the notice was added don&apos;t show it; Virvi still records nothing from
            them for a visitor who has declined.
          </li>
          <li>
            <strong>Your choice is recorded:</strong> each time you choose, Virvi keeps what you chose, which version of the notice it was, the
            scene and platform, and when. It&apos;s kept under a keyed hash of your wallet (or guest id), separate from the per-scene
            pseudonym and never your wallet address, so one choice can cover every scene. It&apos;s kept for as long as Virvi runs scenes; a
            deletion request (below) removes it, except that a final &ldquo;decline&rdquo; is kept so it keeps being honoured.
          </li>
          <li>
            <strong>In the dashboard:</strong> when you&apos;re signed in, Virvi asks once whether it may record errors in your browser and the
            pages you visited just before them (see Error reporting). If you decline, your browser records and sends none. Until you choose,
            nothing is sent. Change it at any time under Privacy in Settings. Each choice is kept with its version and time, while your account
            exists, and is deleted with it. Errors our server records are unaffected: they cover no browsing.
          </li>
        </ul>

        <h2>Retention</h2>
        <p>
          Raw events are kept for the scene owner's plan (7–365 days, unlimited on the top tier and self-hosted installs), 30 days for unclaimed
          scenes, and 7 days for local previews. Aggregated statistics (counts, heatmaps) are kept longer and contain no identities.
        </p>

        <h2>Ads in scenes</h2>
        <p>
          When a scene shows ads, Virvi records when an ad space is in view, looked at or clicked, once per ad space per day. A record holds a
          keyed hash of the scene and your wallet, or a guest session id, never your wallet address. Records made before 17 November 2026 hold the
          wallet address itself. Ad records are kept for 13 months. Daily totals with no identities in them are kept longer, for advertisers&apos;
          reports.
        </p>

        <h2>Terms of Service agreements</h2>
        <p>
          When you agree to the Terms of Service, Virvi records which version you agreed to, when, and whether you agreed when signing up or later. The record is kept while your account exists and is deleted with it.
        </p>

        <h2>Virvi Summit sign-ups</h2>
        <p>
          When you sign up for the Virvi Launch Summit at virvi.io/summit, Virvi stores your email address, your name, how you’ll join (online, in person or with a watch party), your party size or your watch party’s city and expected guests, the sessions you’re interested in, where you came from (the ref in the link you followed, if it had one), and when you agreed to Summit emails. It’s used only to send you emails about the Summit and to plan the event, and only Virvi staff see it. If you sign up again with the same email, the new answers replace the old ones. Your IP address is used briefly to limit repeated sign-ups and is not stored. It’s all deleted by 31 August 2027. To have it deleted sooner, email 
          <a href="mailto:support@virvi.io" className="text-blue-400 underline underline-offset-2 hover:text-blue-300">support@virvi.io</a>.
        </p>

        <h2>AR app launch news</h2>
        <p>
          When you ask on virvi.io/downloads to hear when a Virvi AR app launches, Virvi stores your email address, which apps you chose, and when you agreed. It’s used only to email you once when each of those apps is out, and only Virvi staff see it. If you sign up again with the same email, your new choice replaces the old one. Your IP address is used briefly to limit repeated sign-ups and is not stored. It’s deleted 90 days after the last app you chose launches. To have it deleted sooner, email 
          <a href="mailto:support@virvi.io" className="text-blue-400 underline underline-offset-2 hover:text-blue-300">support@virvi.io</a>.
        </p>

        <h2 id="deleting-your-data">Deleting your data</h2>
        <p>
          In <strong>Settings</strong>, choose <strong>Delete my visitor data</strong> (or call{' '}
          <code className="rounded bg-gray-800 px-1.5 py-0.5 text-sm">POST /api/analytics/me/delete</code> with your session token). This removes your sessions, events and positions from every scene, your ad records, your raffle entries, your
          BEAT data (see BEATs below for tokens already sent), and the record of your choices on the scene notice (a final decline is kept, so
          it keeps being honoured).
          To ask for your data to be deleted, or for help, email{' '}
          <a href="mailto:support@virvi.io" className="text-blue-400 underline underline-offset-2 hover:text-blue-300">support@virvi.io</a>.
        </p>

        <h2>Raffles</h2>
        <p>
          A scene owner can run a raffle. Nothing about you is entered unless you choose to enter and agree to the raffle terms, and only while
          signed in with a verified wallet inside that scene.
        </p>
        <ul className="list-disc pl-5">
          <li>
            <strong>What's shared, and with whom:</strong> your display name (or a shortened wallet address if you have no name) is shown on the
            raffle wheel to everyone in the scene. Your name and wallet address are shared with the scene's host so they can deliver your prize.
            Other visitors never see full wallet addresses (a visitor with no name is shown as a shortened wallet like 0x1234…abcd).
          </li>
          <li>
            <strong>Check-ins:</strong> while you are entered, the scene sends a check-in every 30 seconds so the host can tell who is present.
            Check-ins stop when you withdraw or the raffle ends, and only your total time present and when you were last seen are kept.
          </li>
          <li>
            <strong>Withdrawing:</strong> you can withdraw while the raffle is open or drawn, in the scene or in Settings under Raffle entries (which also lists your entries and wins), and withdrawing deletes your entry. Past draw records keep only an anonymous
            entry id, so they still check out; a withdrawn winner shows there as "Removed entrant" and is left out of later draws.
          </li>
          <li>
            <strong>Retention:</strong> 30 days after a raffle ends, its entries (with your name and wallet address) are deleted. Its draw records keep only
            anonymous entry ids.
          </li>
          <li>
            <strong>Deleting your data:</strong> deleting your data (above) also deletes your raffle entries.
          </li>
        </ul>

        <h2>BEATs</h2>
        <p>
          A BEAT is a free token that shows you were at an event. Nothing about you is stored unless you choose to track your attendance and
          agree to this, while signed in with a verified wallet inside the event's scene (to claim with an account in the Virvi app instead, see BEATs in the Virvi app below):
        </p>
        <blockquote className="my-3 border-l-2 border-gray-700 pl-4 text-gray-400">{beatConsentText('{name}')}</blockquote>
        <p>
          Most hosts leave <strong>Claim automatically</strong> on. Then the text also says &ldquo;{BEAT_AUTO_CLAIM_CONSENT}&rdquo;, and agreeing
          also claims the BEAT for you as soon as you&rsquo;ve been there long enough, so your wallet is recorded on Polygon without a second step.
        </p>
        <ul className="list-disc pl-5">
          <li>
            <strong>What's stored:</strong> your wallet address, your display name, and how long you were present at the event (from a check-in every 30 seconds while you're in the scene; time only counts while the scene is connected to Virvi's live room). To check that your wallet has a Decentraland profile, Virvi asks Decentraland's public profile server about your wallet address when you track and when you claim; only whether a profile exists is kept, for up to a day. To allow only {beatClaimsPerNetworkText()}, Virvi keeps a count per BEAT under a scrambled code (a keyed hash) of your network, never your internet address and not linked to your claim; the counts are deleted once the BEAT's claims are over.
          </li>
          <li>
            <strong>Who sees it:</strong> the event's hosts (the BEAT's creator, and anyone who can run events in its scenes) see your display name, wallet and whether you claimed, even when the scene's wallet visibility for analytics is off, because you agreed to it for the BEAT. Virvi staff can also see them, to fix problems.
          </li>
          <li>
            <strong>On the blockchain:</strong> once your BEAT is sent, the token, your wallet address and when it was sent are recorded on Polygon, a public blockchain. Anyone can see them, and they can't be deleted, by you or by Virvi. The BEAT's name, picture and place are served by Virvi.
          </li>
          <li>
            <strong>Stopping:</strong> you can stop tracking at any time before you claim, which deletes what was stored. If the host cancels the BEAT, what tracking stored is deleted too.
          </li>
          <li>
            <strong>Retention:</strong> if you opted in but never claimed, your data is deleted 30 days after the BEAT ends. The list of wallets in each transaction Virvi sends is deleted 30 days after it settles (or 30 days after it was made, if it never settles); the transaction's id stays. If you claimed, your wallet address and display name are kept with your BEAT until you delete your data (above). When a BEAT or giveaway item reaches your wallet, your account gets a notice in the dashboard's bell naming it; these are kept 90 days, can be turned off in Settings, and go when you delete your data. If a host removed your claim and you then delete your data, Virvi keeps only that claim's wallet address, so it can't claim that BEAT again, until 30 days after the BEAT ends; hosts don't see it.
          </li>
          <li>
            <strong>Deleting your data:</strong> deleting your data (above), or your account, deletes your BEAT data that hasn't been sent, though your wallet address can stay in Virvi's transaction records for up to 30 days. For a BEAT already sent, the token stays in your wallet and on the blockchain, but Virvi removes your display name, how long you were there and the link to your account. A BEAT being sent at that moment is hidden from the host at once; once the send settles, it is deleted if the send failed, or unlinked like this if it arrived.
          </li>
          <li>
            <strong>A lost or stolen wallet:</strong> you can ask Virvi to move your BEATs to a new wallet (Settings, Move my BEATs to a new wallet). Virvi stores both wallets, your reason, your account, and how your session signed in when you asked or cancelled; reviewers see these with your account's name and email, and you see the reviewer's note. Virvi also records when and how each wallet was linked to your account, and unlinks and blocks. If approved, the old wallet is blocked from your account and from BEATs (it can't sign in to your account, its sessions there are refused, and it can never collect a BEAT again), your API keys and paired devices are removed, and a reviewer may also remove and block other wallets linked while signed in with the old wallet. The move is recorded on Polygon for good: anyone can see that the old wallet was replaced by the new one for that BEAT, and the Safe's signers see both wallets in the transaction file. The old copy stays in the old wallet and can never move. Hosts see your new wallet marked as reissued. Requests are deleted 30 days after they close, or when you delete your data; if you delete your data while a move is under way, Virvi keeps only the two wallets, the BEAT numbers and the state, with no link to you, until it finishes or is withdrawn (and for 7 days after a withdrawal, in case the transaction goes through anyway). A blocked wallet stays blocked after you delete your data or your account: Virvi keeps only its address and why it was blocked.
          </li>
        </ul>

        <h2>BEATs in the Virvi app</h2>
        <p>
          In the Virvi app (iPhone) you can earn a BEAT in an AR space, by time present while the space is shown, or in person, by scanning the event's printed ARC near the venue. Nothing about you is stored unless you choose to track your attendance and agree to this:
        </p>
        <blockquote className="my-3 border-l-2 border-gray-700 pl-4 text-gray-400">{beatAppConsentText('{name}')}</blockquote>
        <ul className="list-disc pl-5">
          <li>
            <strong>Signing in:</strong> you sign in to the Virvi app with your Virvi account, through virvi.io's sign-in, which includes Sign in with Apple. Apple may give Virvi a private relay email instead of your own. Virvi treats that email as verified and never merges the account with another one by email.
          </li>
          <li>
            <strong>What's stored:</strong> your account, how long you were present (in an AR space, while the space is shown; at an in-person event, from your check-in) and, when you claim, the wallet you choose. Minutes from Decentraland and from AR spaces add up toward one claim. You get one claim per BEAT. If you have several wallets, you choose one for each BEAT.
          </li>
          <li>
            <strong>Location:</strong> the app reads your location only at two moments: when you check in to an in-person BEAT and when you claim it. It is compared with the event's venue pin and is not stored.
          </li>
          <li>
            <strong>App Attest:</strong> Apple's device check proves a request comes from the genuine Virvi app. Virvi stores a key made for that install of the app, not your Apple ID or a device identifier. While you have an account, the key is linked to it. If you delete your BEAT data or your account, the key itself stays, and once your account is deleted it has no account linked. A BEAT that was already sent keeps the key's id next to its public wallet, so one install can't claim the same BEAT twice.
          </li>
          <li>
            <strong>Waiting claims:</strong> if you have no wallet linked, your BEAT is saved and holds one of the limited copies. It is sent when you link a wallet, and sent again if the first try failed, when you link the wallet again or open your collection. It is kept until it's sent, the host removes it, or you delete your data or your account, and it is never lost to the 30-day clean-up.
          </li>
          <li>
            <strong>Venue maps (for hosts):</strong> when you set a venue pin for an in-person BEAT, your browser loads the map's tiles from OpenStreetMap, which sees your IP address and the area you are looking at. When you choose Suggest from address, Virvi sends the venue address to OpenStreetMap's Nominatim service to suggest a pin. Visitors' locations are never sent to OpenStreetMap.
          </li>
          <li>
            <strong>Quest headsets:</strong> you sign a headset in by entering its code at virvi.io/pair or in the Virvi app on your phone. On a Quest you can earn BEATs in AR spaces; in-person BEATs are phone-only. The headset's sign-in tokens are stored encrypted on the headset.
          </li>
          <li>
            <strong>Stopping and deleting:</strong> you can stop tracking before you claim, which deletes what was stored. Who sees your data and what goes on the blockchain are as described under BEATs above. Deleting your data or account deletes your BEAT data that hasn't been sent, as described there, but not the install key described above.
          </li>
        </ul>

        <h2>BEATs scanned at the door</h2>
        <p>
          At an in-person event, the host&apos;s staff can scan your wallet&apos;s QR code (the address your wallet app shows under Receive), or your BEAT pass (a QR code on your virvi.io BEATs page that names your account and changes every minute), to claim the event&apos;s BEAT for you. Showing them the code is how you ask for it: nothing is tracked beforehand, and nothing else about you is read. You can also tell them your .eth name: Virvi looks up the wallet it points to on Ethereum (a public lookup that sends only the name) and stores the wallet, not the name.
        </p>
        <ul>
          <li><strong>What&apos;s stored:</strong> the wallet address in the code (or, for a pass, your account and the first wallet linked to it, if any), the time it was scanned and who on the host&apos;s team scanned it. If that wallet signs in to a Virvi account, the claim is linked to the account, so you get the usual notice when your BEAT arrives. No location, device or network details are stored.</li>
          <li><strong>Who sees it:</strong> the event&apos;s hosts see your wallet, your display name if your account has one, and who scanned you. Virvi staff can also see them, to fix problems.</li>
          <li><strong>On the blockchain, retention and deleting your data:</strong> as for any BEAT above. Once it&apos;s sent, your wallet, the BEAT and when it was sent are recorded on Polygon for good; deleting your data removes the link to your account and who scanned you.</li>
        </ul>

        <h2>BEATs claimed with a code at the door</h2>
        <p>At an in-person event you can scan the host&apos;s claim code, which opens virvi.io/claim. You sign in, agree to this text, and claim:</p>
        <blockquote>{beatCodeConsentText('{name}')}</blockquote>
        <ul>
          <li><strong>What&apos;s stored:</strong> your account, your display name, the wallet the BEAT goes to (or that it&apos;s waiting for one) and when you agreed. Your browser keeps the code&apos;s ticket for up to 15 minutes while you sign in. No location, device or network details are stored.</li>
          <li><strong>Who sees it, on the blockchain, retention and deleting your data:</strong> as for any BEAT above. A BEAT waiting for a wallet is kept as described under BEATs in the Virvi app.</li>
        </ul>

        <h2>BEATs in Hyperfy worlds</h2>
        <p>
          In a Hyperfy world running the Virvi app, the app shows you the BEAT&apos;s code once you&apos;ve been in the world for the time the host asks. The world&apos;s server counts that time itself, and Virvi isn&apos;t told who&apos;s in the world. You claim on virvi.io with the code, under the same text and rules as a code at the door, above, and the claim records that it came from Hyperfy.
        </p>

        <h2>Community streams</h2>
        <p>
          If you share a stream as a community stream, Virvi stores what you send (the stream, its name, description, thumbnail link, rating and usual schedule), your agreement to the sharing text and when you agreed, and Virvi&apos;s review decisions and notes. Venues browsing community streams see the stream&apos;s name, details and your display name, never your stream key or an outside stream&apos;s link. Virvi tries an outside link when you send it, and every minute once it&apos;s approved, to check it plays; those checks come from Virvi&apos;s server and carry nothing about any visitor. Your stream&apos;s card shows you the names of the venues that list it, and a count of the visitors in the venues playing it now: a number only, never who, and visitors who turned analytics off aren&apos;t in it. Withdrawing a stream takes it off the list; deleting your account deletes it.
        </p>

        <h2>Virvi AR on Quest</h2>
        <p>
          Virvi AR is the Meta Quest app that shows a Virvi space in your room. It talks to virvi.io. Pictures, videos and 3D models in a space load from wherever its owner hosts them, which may be outside virvi.io; those hosts see the headset&apos;s network address like any website would.
        </p>
        <ul className="list-disc pl-5">
          <li>
            <strong>Every visitor sends:</strong> the code of the ARC you look at, to find its space; a request for the space's contents
            (the space feed); and anonymous visit events: when you arrive and leave, and where your head is (every few seconds), in the space's own
            coordinates rather than your room's. Each visit uses a fresh random id that is never stored, so visits can't be linked to you
            or to each other.
          </li>
          <li>
            <strong>A report, if you send one:</strong> a visitor can report a space from the menu. A report sends only the space, the reason you
            chose, the app name and the time. Nothing that identifies you is sent or stored with it.
          </li>
          <li>
            <strong>Builders also send:</strong> the edits they make to a space, the alignment of an ARC, and the pairing of their headset (including the headset model)
            with a Virvi account. The headset proves who it is with a secret kept in its encrypted storage; the server stores only a hash of it.
          </li>
          <li>
            <strong>Never sent:</strong> camera images and room scans. The headset's cameras are used on the headset to find ARCs, and
            your room's walls and surfaces are used on the headset to hide virtual things behind real ones and to snap items to walls.
            Neither leaves the headset.
          </li>
        </ul>
        <p>
          Visit events follow the same retention as the rest of Virvi analytics, above. They carry no identity, so there is nothing to look up
          or delete for a single visitor. A builder can revoke a paired headset on virvi.io, which stops it from editing. To ask for your data to be
          deleted, or for help, email{' '}
          <a href="mailto:support@virvi.io" className="text-blue-400 underline underline-offset-2 hover:text-blue-300">support@virvi.io</a>.
        </p>

        <h2>Error reporting</h2>
        <p>
          When something goes wrong on virvi.io, the page (if you allowed it; see Your choices) and our server record the error so we can find and fix it. A report holds the error
          message, the page, the build of Virvi, your browser and operating system, your organization and scene ids, the time, and the last few
          things you did: pages you opened, the names of buttons and links you clicked, and the requests the page made (their address, result and
          timing). Before anything leaves your browser, tokens, email addresses, wallet addresses, secrets and the query part of web addresses are
          removed. It never includes what you type, passwords, wallet signatures, payment details, or what the page sent or received, other than
          the error message that came back.
        </p>
        <ul className="list-disc pl-5">
          <li>
            <strong>How you're counted:</strong> by a keyed hash of your account id, so we can see how many people an error reached without
            storing who. To count how many different places an error comes from, we also keep a hash of your network address made with a random
            key that changes every day. The key and those hashes are deleted after 2 days, after which they can't be traced back to an address or
            linked to another day. Your address itself is never stored.
          </li>
          <li>
            <strong>How long:</strong> error details, the account hashes and the breakdowns by page, browser and release are kept for 30 days.
            Hourly counts of each kind of error, with no identity, are kept for 400 days.
          </li>
          <li>
            <strong>If you send a report:</strong> when a page breaks it records the error without your account. If something you were doing
            fails and we need more detail, we may ask you about it, at most once a day; you can turn that off in Settings (or from the
            message itself). Whether you report from there, a crash page or Report a bug in the menu, you see exactly what will be sent before
            you press Submit, and nothing is sent before that. A report you send (what you wrote, that preview and a screenshot if you add one)
            is linked to your account if you're signed in, so we can follow up. Reports are kept for 400 days, and screenshots for 30
            days. Ask us at{' '}
            <a href="mailto:support@virvi.io" className="text-blue-400 underline underline-offset-2 hover:text-blue-300">support@virvi.io</a> to have one deleted sooner.
          </li>
          <li>
            <strong>Asking only when it helps:</strong> to ask you at most once a day, and to say &ldquo;we know about this&rdquo; only once
            for each problem, we keep when we last asked you and which problems we told you about by the account hash above (never your
            account itself), for 30 days, and on your account only whether you turned asking off; if you're not signed in, this browser
            keeps it.
          </li>
          <li>
            <strong>Our issue tracker:</strong> when automatic bug filing is turned on, the details of errors that keep happening (the redacted
            messages, pages, steps and counts above) are sent to Linear, the issue tracker we use, as bug reports, without your account. A report
            you choose to send is added to that bug with what you wrote (with email addresses and similar details removed) and, if you're
            signed in, your account id, never your name or email. Screenshots stay with us and are not sent to Linear. Those Linear comments
            aren't removed by the 400-day limit or when you delete your account; ask us at support@virvi.io and we'll remove them.
          </li>
        </ul>

        <h2>Assistant</h2>
        <p>
          The Virvi Assistant on the dashboard keeps your conversations with it until you delete them. To write its replies, what you type and the
          dashboard information it looks up for you (such as your scenes and their settings) are processed by Anthropic. When the assistant
          changes something for you, we keep a record of the change so you can undo it. That record stays after you delete the conversation, without
          the message text. See the{' '}
          <a href="/docs/dashboard/assistant/" className="text-blue-400 underline underline-offset-2 hover:text-blue-300">assistant guide</a>{' '}
          for what it can do.
        </p>
        <p>
          <strong>AI agents with an API key:</strong> when an agent you connect uses Virvi through its MCP server, Virvi records each tool it used,
          the scene it named, whether it worked and when, against that key. You see this under Settings, API Keys, Activity. It&apos;s kept 90 days
          and goes when you delete the key.
        </p>

        <h2>Advertiser early access</h2>
        <p>
          When you ask for advertising early access on virvi.io, Virvi stores the email address, name, company or project, website and message you
          enter, and the time you sent the form. It's used only to contact you about advertising on Virvi. If you send the form again with the same
          email, the new answers replace the old ones (fields you leave blank keep what you sent before). Your IP address is used briefly to
          limit repeated submissions and is not stored. To be removed from the list, email{' '}
          <a href="mailto:sales@virvi.io" className="text-blue-400 underline underline-offset-2 hover:text-blue-300">sales@virvi.io</a>.
        </p>

        <h2>Exporting and backing up your data</h2>
        <p>
          <strong>Export your data</strong> in Settings downloads everything your account owns as JSON and CSV files: your account and sign-in
          methods (never a password), your scenes, events, BEATs you issued with their claimants, BEATs you claimed, giveaways, and a list of the
          files you uploaded. Nothing is kept on our side when you download it. See 
          <a href="/docs/dashboard/export-your-data/" className="text-blue-400 underline underline-offset-2 hover:text-blue-300">Export Your Data</a>.
        </p>
        <p>
          <strong>Automatic backups</strong>, if you set them up, put that same export in storage you choose once a day. Virvi keeps the storage
          address, bucket, folder and access key ID you enter, and the secret key encrypted; it&apos;s never shown again. Virvi also keeps the time,
          size and name of the last backup, and the last error, to show you in Settings. <strong>Stop</strong> deletes the settings and the key. The
          backups already in your storage are yours, and Virvi never reads them.
        </p>

        <h2>Reports on What&apos;s on</h2>
        <p>
          Anyone can report a listing on What&apos;s on. Virvi keeps the listing&apos;s title, the reason and any details you write, and a keyed hash
          of your network, so one network can&apos;t report the same listing over and over. Your IP address itself is not stored. Virvi&apos;s team
          uses reports only to decide whether a listing stays up, and keeps them, with what was decided, as a record.
        </p>

        <h2>Warnings and suspensions</h2>
        <p>
          If Virvi&apos;s team warns or suspends an account, it records the reason, who decided and when, and emails the account&apos;s confirmed
          address. A suspended account can&apos;t sign in or use the API, and its events leave What&apos;s on, until the suspension is lifted. To
          appeal, reply to the email.
        </p>

        <h2 id="services">Services that process your data</h2>
        <p>Virvi uses these services to run. Each gets only what it needs for its part.</p>
        <div className="-mx-4 overflow-x-auto px-4">
          <table className="mt-3 w-full min-w-[36rem] text-left text-sm">
            <thead><tr className="text-gray-400"><th className="pb-2 pr-3 font-medium">Service</th><th className="pb-2 pr-3 font-medium">What for</th><th className="pb-2 font-medium">What it handles</th></tr></thead>
            <tbody>
              <tr className="border-t border-gray-800"><td className="py-2 pr-3 align-top text-white">Railway</td><td className="py-2 pr-3 align-top">Runs Virvi&apos;s servers and database</td><td className="py-2 align-top">Everything Virvi stores</td></tr>
              <tr className="border-t border-gray-800"><td className="py-2 pr-3 align-top text-white">Cloudflare</td><td className="py-2 pr-3 align-top">File storage (R2), the bot check before trying Virvi without an account (Turnstile)</td><td className="py-2 align-top">Files you upload, Studio files, scene imports; your browser&apos;s answer to the bot check</td></tr>
              <tr className="border-t border-gray-800"><td className="py-2 pr-3 align-top text-white">Fly.io</td><td className="py-2 pr-3 align-top">Runs hosted Hyperfy worlds, the Design Studio&apos;s workers, scene code builds and previews, and live streaming</td><td className="py-2 align-top">Your world&apos;s files, your designs, your scene code, your stream</td></tr>
              <tr className="border-t border-gray-800"><td className="py-2 pr-3 align-top text-white">Postmark</td><td className="py-2 pr-3 align-top">Sends email</td><td className="py-2 align-top">Your email address and the emails Virvi sends you</td></tr>
              <tr className="border-t border-gray-800"><td className="py-2 pr-3 align-top text-white">Stripe</td><td className="py-2 pr-3 align-top">Payments</td><td className="py-2 align-top">What you buy, and your payment details, which Virvi never sees</td></tr>
              <tr className="border-t border-gray-800"><td className="py-2 pr-3 align-top text-white">Anthropic</td><td className="py-2 pr-3 align-top">The Assistant, the Design Studio&apos;s Claude agent, and Improve my prompt</td><td className="py-2 align-top">What you type to them, and the scene or design information they work on</td></tr>
              <tr className="border-t border-gray-800"><td className="py-2 pr-3 align-top text-white">OpenAI and xAI</td><td className="py-2 pr-3 align-top">The Design Studio&apos;s Codex and Grok agents, when you choose them</td><td className="py-2 align-top">Your prompts and design files</td></tr>
              <tr className="border-t border-gray-800"><td className="py-2 pr-3 align-top text-white">Google, Discord and Apple</td><td className="py-2 pr-3 align-top">Signing in with them, when you choose it</td><td className="py-2 align-top">Your name and email address from that service</td></tr>
              <tr className="border-t border-gray-800"><td className="py-2 pr-3 align-top text-white">Discord</td><td className="py-2 pr-3 align-top">Telling Virvi&apos;s team when you ask for Studio help</td><td className="py-2 align-top">Your design&apos;s name, your display name and a link to the design</td></tr>
              <tr className="border-t border-gray-800"><td className="py-2 pr-3 align-top text-white">PublicNode</td><td className="py-2 pr-3 align-top">Reading and writing to Polygon and Ethereum, for BEATs, giveaways and .eth names</td><td className="py-2 align-top">Wallet addresses and transactions, which are public on those blockchains anyway</td></tr>
              <tr className="border-t border-gray-800"><td className="py-2 pr-3 align-top text-white">Decentraland</td><td className="py-2 pr-3 align-top">Publishing your scenes, events and wearables there, and reading profiles, names and events</td><td className="py-2 align-top">What you choose to publish there, and public wallet information</td></tr>
            </tbody>
          </table>
        </div>
        <p>A self-hosted Virvi server uses only the services its owner sets up.</p>
      </article>
    </main>
  )
}
