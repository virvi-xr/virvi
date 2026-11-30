import { READ_TOOLS } from './read.js'
import { WRITE_TOOLS } from './write.js'
import { LOCAL_TOOLS } from './local.js'
import { STUDIO_TOOLS } from './studio.js'
import { SHOWS_TOOLS } from './shows-tools.js'
import { DEPLOY_TOOLS } from './deploy.js'
import { COLLABORATOR_TOOLS } from './collaborators.js'
import { GIVEAWAY_TOOLS } from './giveaways.js'
import { RULE_TOOLS } from './rules-tools.js'
import { SCENE_CODE_TOOLS } from './scene-code-tools.js'
import type { ToolDef } from './types.js'

/** Every assistant tool, by name. */
export const TOOLS: Record<string, ToolDef<any>> = Object.fromEntries([...READ_TOOLS, ...WRITE_TOOLS, ...STUDIO_TOOLS, ...SHOWS_TOOLS, ...DEPLOY_TOOLS, ...COLLABORATOR_TOOLS, ...GIVEAWAY_TOOLS, ...RULE_TOOLS, ...SCENE_CODE_TOOLS, ...LOCAL_TOOLS].map((t) => [t.name, t]))
