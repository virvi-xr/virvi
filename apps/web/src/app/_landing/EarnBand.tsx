const POINTS = [
  { title: 'Any screen becomes an ad space', text: 'Play ads, or your own playlist with ads in between. Or place a standalone billboard.' },
  { title: 'Ads never interrupt your stream', text: "Video ads step aside while you're live, and come back when you finish." },
  { title: 'Muted video ads, labelled and capped', text: 'Every ad is marked as an ad, and no visitor sees the same one over and over.' },
]

export function EarnBand() {
  return (
    <section className="border-y border-blue-800 bg-blue-950/60">
      <div className="mx-auto grid max-w-6xl gap-10 px-4 py-14 sm:px-6 md:grid-cols-[1fr_1.4fr]">
        <div>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <p className="text-sm font-medium text-blue-300">Earn from your scene</p>
            <span className="rounded-full bg-blue-400/15 px-2.5 py-0.5 text-xs font-medium text-blue-300">Partner · Early Access</span>
          </div>
          <h2 className="text-3xl font-semibold tracking-tight text-white sm:text-4xl">Your scene can pay you</h2>
          <p className="mt-4 max-w-md leading-relaxed text-gray-300">
            Turn your screens into ad spaces ready for partner campaigns configured by Virvi&apos;s team while self-serve payouts are in development. When no partner campaign is running, Virvi&apos;s own house ads keep the slot active.
          </p>
        </div>
        <ul className="grid gap-6 sm:grid-cols-3">
          {POINTS.map((p) => (
            <li key={p.title} className="border-t-2 border-accent pt-4">
              <h3 className="font-semibold text-white">{p.title}</h3>
              <p className="mt-2 text-sm leading-relaxed text-gray-400">{p.text}</p>
            </li>
          ))}
        </ul>
      </div>
    </section>
  )
}
