import type { Metadata } from 'next'
import { CustomBeatsExplainer } from '@/components/beats/CustomBeatsExplainer'
import { beatDisplay } from '@/lib/beat-fonts'

export const metadata: Metadata = {
  title: 'Custom BEATs: your own branded attendance token on Virvi',
  description:
    'Deploy your own wallet-owned attendance token contract using the open-source BEAT template — or import an existing ERC-1155/ERC-721 contract — with gasless claiming, verified attendance, and zero lock-in.',
}

/** virvi.io/beat/custom: explainer for running custom/branded attendance tokens on Virvi's BEAT engine. */
export default function CustomBeatsPage() {
  return <CustomBeatsExplainer fontClassName={beatDisplay.variable} />
}
