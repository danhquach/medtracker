import { useEffect, useId, useRef, useState } from 'react'
import type { Medication, MedForm as MedFormKind, Schedule } from '../../lib/types'
import type { MedInput, ScheduleInput } from '../../data/meds'
import type { Suggestion } from '../autocomplete/sources'
import type { Product } from '../dinLookup/types'
import { Button } from '../../components/Button'
import MedDetailsFields from './MedDetailsFields'
import { LabelCheck, LabelFillNotice, type LabelFill } from './LabelFill'
import { draftOf, newSchedule, scheduleErrors } from './scheduleDrafts'
import DinNpnField from './DinNpnField'
import NameAutocomplete from './NameAutocomplete'
import ScheduleEditor from './ScheduleEditor'
import { isStopped, stockUnit } from './summary'
import { FORMS, clip, toMedInput, toScheduleInput, validateMed, type FieldErrors, type ScheduleDraft } from './validate'
import { errorText } from '../../lib/errorText'

export default function MedForm({
  med,
  schedules,
  meds,
  remoteSuggestions,
  today,
  onSave,
  onCancel,
  manage,
}: {
  med?: Medication
  schedules?: Schedule[]
  meds: Medication[]
  remoteSuggestions: boolean
  today: string
  onSave: (med: MedInput, schedules: ScheduleInput[]) => Promise<void>
  onCancel: () => void
  /** Editing an existing med: pause, stop and delete it from here too. */
  manage?: { onPause: () => void; onStop: () => void; onDelete: () => void }
}) {
  const [name, setName] = useState(med?.name ?? '')
  const [strength, setStrength] = useState(med?.strength ?? '')
  const [form, setForm] = useState<string>(med?.form ?? '')
  const [notes, setNotes] = useState(med?.notes ?? '')
  const [units, setUnits] = useState((med?.units_per_dose ?? 1).toString())
  const [stock, setStock] = useState(med?.stock?.toString() ?? '')
  const [openedStock] = useState(stock) // `med` can be reloaded while the form is open
  const [threshold, setThreshold] = useState((med?.refill_threshold_days ?? 7).toString())
  const [notify, setNotify] = useState(med?.notify ?? true)
  const [drafts, setDrafts] = useState<ScheduleDraft[]>(schedules && schedules.length > 0 ? schedules.map(draftOf) : [newSchedule()])
  const [chips, setChips] = useState<string[]>([])
  const [din, setDin] = useState('')
  const [labelFill, setLabelFill] = useState<LabelFill | null>(null)
  const [checked, setChecked] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const formRef = useRef<HTMLFormElement>(null)
  const moreRef = useRef<HTMLDetailsElement>(null)
  const uid = useId()
  const id = (field: string) => `${uid}-${field}`
  const unit = stockUnit((FORMS as string[]).includes(form) ? (form as MedFormKind) : null, 2)
  const draft = { name, strength, form, notes, notify, units_per_dose: units, stock, refill_threshold_days: threshold }
  // Errors show from the first Save on and update as the user fixes them.
  const original = med ? { name: med.name, strength: med.strength, notes: med.notes } : undefined
  const errors: FieldErrors = attempt > 0 ? validateMed(draft, drafts, original) : {}
  // A filled form can't be saved until the user ticks that they checked it against the label.
  const needsTick = labelFill !== null && !checked
  /** A field still holding the value the match put there. */
  const fromLabel = (field: keyof LabelFill['filled'], v: string) => !!labelFill && v !== '' && v === labelFill.filled[field]
  const fromLabelProps = (field: keyof LabelFill['filled'], v: string) =>
    fromLabel(field, v) ? { className: 'from-label', hint: 'from label' } : {}

  // After a failed Save: reveal every invalid field (open its collapsed sections) and focus the first.
  useEffect(() => {
    if (attempt === 0) return
    const invalid = [...(formRef.current?.querySelectorAll<HTMLElement>('[aria-invalid="true"]') ?? [])]
    for (const el of invalid) {
      for (let d = el.closest('details'); d; d = d.parentElement?.closest('details') ?? null) d.open = true
    }
    invalid[0]?.focus()
  }, [attempt])

  function pick(s: Suggestion) {
    setName(s.name)
    setChips(s.strengths ?? [])
    if (s.form && (FORMS as string[]).includes(s.form)) setForm(s.form)
  }

  // A new match overwrites name, strength and form even if hand-edited; safe because the tick resets.
  function fillFrom(p: Product, viaScan: boolean) {
    const filled = { name: clip('name', p.name), strength: clip('strength', p.strength), form: p.form }
    setName(filled.name)
    setStrength(filled.strength)
    setForm(filled.form)
    setChips([])
    if (moreRef.current) moreRef.current.open = true
    setLabelFill({ number: p.number, kind: p.kind, discontinued: p.discontinued, filled, viaScan })
    setChecked(false)
  }

  // Any change to the number drops the fill: untouched label fields clear, the user's own edits stay.
  // So product A's details can't be saved under number B, and the banner never shows another number.
  function changeDin(digits: string) {
    setDin(digits)
    if (!labelFill || digits === labelFill.number) return
    if (fromLabel('name', name)) setName('')
    if (fromLabel('strength', strength)) setStrength('')
    if (fromLabel('form', form)) setForm('')
    setLabelFill(null)
    setChecked(false)
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    // Holds for every way of submitting (Enter in a field too), not just the disabled button.
    if (needsTick) return
    setSaveError(null)
    setAttempt((n) => n + 1)
    if (Object.keys(validateMed(draft, drafts, original)).length > 0) return
    setSaving(true)
    // Untouched stock on edit is left out, so a refill or dose taken while the form was open isn't overwritten.
    const { stock: newStock, ...input } = toMedInput(draft)
    const stockChanged = !med || stock !== openedStock
    try {
      await onSave(
        { ...input, ...(stockChanged ? { stock: newStock } : {}), ...(med ? { id: med.id } : {}) },
        drafts.map(toScheduleInput),
      )
    } catch (err) {
      setSaveError(errorText(err, 'Could not save medication'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <form className="stack med-form" onSubmit={submit} noValidate ref={formRef}>
      {/* New meds only. */}
      {!med && <DinNpnField value={din} onChange={changeDin} onMatch={fillFrom} />}
      {!med && <LabelFillNotice labelFill={labelFill} />}
      <NameAutocomplete
        value={name}
        onChange={(v) => {
          setName(v)
          setChips([])
        }}
        onPick={pick}
        meds={meds}
        remoteEnabled={remoteSuggestions}
        error={errors.name}
        fromLabel={fromLabel('name', name)}
      />
      {chips.length > 0 && (
        <div className="row" role="group" aria-label="Strengths">
          {chips.map((c) => (
            <Button
              key={c}
              className="chip"
              aria-pressed={strength === c}
              onClick={() => {
                setStrength(c)
                if (moreRef.current) moreRef.current.open = true
              }}
            >
              {c}
            </Button>
          ))}
        </div>
      )}

      {drafts.map((d, i) => (
        <ScheduleEditor
          key={i}
          value={d}
          today={today}
          errors={scheduleErrors(errors, i)}
          idPrefix={id(`s${i}`)}
          onChange={(s) => setDrafts(drafts.map((x, j) => (j === i ? s : x)))}
          onRemove={drafts.length > 1 ? () => setDrafts(drafts.filter((_, j) => j !== i)) : undefined}
        />
      ))}
      <Button onClick={() => setDrafts([...drafts, newSchedule()])}>
        Add schedule
      </Button>

      <MedDetailsFields
        detailsRef={moreRef}
        open={!!med}
        values={{ strength, form, notes, units, stock, threshold, notify }}
        set={{ strength: setStrength, form: setForm, notes: setNotes, units: setUnits, stock: setStock, threshold: setThreshold, notify: setNotify }}
        unit={unit}
        errors={errors}
        fromLabelProps={fromLabelProps}
      />

      <div className="form-actions">
        {saveError && (
          <p role="alert" className="field-error">
            {saveError}
          </p>
        )}
        {labelFill && <LabelCheck checked={checked} needsTick={needsTick} onChange={setChecked} hintId={id('tick-hint')} />}
        <div className="row">
          <Button type="submit" variant="primary" disabled={saving || needsTick}>
            Save
          </Button>
          <Button onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </div>

      {med && manage && (
        <div className="row" role="group" aria-label="Manage medication">
          <Button onClick={manage.onPause}>
            {med.paused ? 'Resume' : 'Pause'}
          </Button>
          {schedules?.some((s) => s.kind !== 'prn') && !isStopped(schedules, today) && (
            <Button onClick={manage.onStop}>
              Stop…
            </Button>
          )}
          <Button variant="danger" onClick={manage.onDelete}>
            Delete…
          </Button>
        </div>
      )}
    </form>
  )
}
