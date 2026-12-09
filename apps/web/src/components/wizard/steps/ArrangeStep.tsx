'use client'
import type { Dispatch } from 'react'
import { useI18n } from '@/lib/i18n/context'
import type { WizardAction, WizardState } from '@/lib/wizard/state'
import { RoomSetOptionsFields } from '@/components/room-set/RoomSetOptionsFields'
import type { RoomSetPreview } from '../useRoomSetPreview'

export function ArrangeStep({ state, dispatch, roomPreview, selectedKey, setSelectedKey, moveSpawn, setMoveSpawn }: {
  state: WizardState
  dispatch: Dispatch<WizardAction>
  roomPreview: RoomSetPreview
  selectedKey: string | null
  setSelectedKey: (k: string | null) => void
  moveSpawn: boolean
  setMoveSpawn: (v: boolean) => void
}) {
  const { t } = useI18n()
  const selected = state.items.find((i) => i.key === selectedKey) ?? null
  return (
    <div className="space-y-4 text-sm">
      {state.roomSet && <RoomSetControls roomSet={state.roomSet} dispatch={dispatch} preview={roomPreview} />}
      <p className="text-gray-300">
        {t('wizard.arrangeHint')}
      </p>
      <label className="flex items-center gap-2 text-gray-200">
        <input type="checkbox" checked={moveSpawn} onChange={(e) => setMoveSpawn(e.target.checked)} />
        {t('wizard.moveSpawn')}
      </label>
      {moveSpawn && <p className="text-xs text-gray-500">{t('wizard.moveSpawnHint')}</p>}
      {selected ? (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-gray-800 bg-gray-950 px-3 py-2">
          <span className="mr-auto truncate text-gray-200">{selected.asset.name}</span>
          <button type="button" onClick={() => dispatch({ type: 'rotateItem', key: selected.key })} className="rounded bg-gray-800 px-2.5 py-1 hover:bg-gray-700">{t('wizard.turn90')}</button>
          <button type="button" onClick={() => { dispatch({ type: 'removeItem', key: selected.key }); setSelectedKey(null) }}
            className="rounded px-2.5 py-1 text-red-300 hover:bg-white/5">{t('syncHyperfy.remove')}</button>
        </div>
      ) : (
        state.items.length > 0 && <p className="text-xs text-gray-500">{t('wizard.clickToSelect')}</p>
      )}
    </div>
  )
}

/** The room set's look. The preview follows each change. */
function RoomSetControls({ roomSet, dispatch, preview }: {
  roomSet: NonNullable<WizardState['roomSet']>
  dispatch: Dispatch<WizardAction>
  preview: RoomSetPreview
}) {
  const { t } = useI18n()
  return (
    <fieldset className="space-y-3 rounded-md border border-gray-800 bg-gray-950 p-3">
      <legend className="px-1 text-gray-200">{t('wizard.yourRoom')}</legend>
      <RoomSetOptionsFields options={roomSet.options} onChange={(options) => dispatch({ type: 'setRoomSetOptions', options })} />
      {preview.loading && <p className="text-xs text-gray-500" role="status">{t('wizard.buildingPreview')}</p>}
      {preview.error && <p className="text-xs text-red-300" role="alert">{preview.error}</p>}
    </fieldset>
  )
}
