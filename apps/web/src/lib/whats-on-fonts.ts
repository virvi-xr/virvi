// What's on's display face (LIV-244): Big Shoulders, condensed like a transit sign. One variable font, no
// weight list (see beat-fonts.ts for why).
import { Big_Shoulders } from 'next/font/google'

export const woDisplay = Big_Shoulders({ subsets: ['latin'], variable: '--font-wo-display', display: 'swap' })
