import type { RefObject } from 'react'
import { NumberField, SelectField, TextField } from '../../components/Field'
import { FORMS, MED_TEXT_LIMITS, limitHint, type FieldErrors } from './validate'

export interface DetailsValues {
  strength: string
  form: string
  notes: string
  units: string
  stock: string
  threshold: string
  notify: boolean
}

type LabelProps = (field: 'name' | 'strength' | 'form', v: string) => { className?: string; hint?: string }

/** The collapsible "More details" section: strength, form, notes, dose, stock, refill threshold, reminder. */
export default function MedDetailsFields({
  detailsRef,
  open,
  values,
  set,
  unit,
  errors,
  fromLabelProps,
}: {
  detailsRef: RefObject<HTMLDetailsElement | null>
  open: boolean
  values: DetailsValues
  set: { [K in keyof DetailsValues]: (v: DetailsValues[K]) => void }
  unit: string
  errors: FieldErrors
  fromLabelProps: LabelProps
}) {
  return (
    <details className="more" ref={detailsRef} open={open || undefined}>
      <summary>More details</summary>
      <div className="stack">
        <TextField
          label="Strength"
          value={values.strength}
          onChange={(e) => set.strength(e.target.value)}
          placeholder="e.g. 200 mg"
          maxLength={MED_TEXT_LIMITS.strength}
          error={errors.strength}
          {...fromLabelProps('strength', values.strength)}
          hint={[fromLabelProps('strength', values.strength).hint, limitHint('strength', values.strength)].filter(Boolean).join(' · ') || undefined}
        />
        <SelectField label="Form" value={values.form} onChange={(e) => set.form(e.target.value)} {...fromLabelProps('form', values.form)}>
          <option value="">—</option>
          {FORMS.map((f) => (
            <option key={f} value={f}>
              {f}
            </option>
          ))}
        </SelectField>
        <TextField
          label="Notes"
          value={values.notes}
          onChange={(e) => set.notes(e.target.value)}
          maxLength={MED_TEXT_LIMITS.notes}
          error={errors.notes}
          hint={limitHint('notes', values.notes)}
        />
        <NumberField
          label={`Amount per dose (${unit})`}
          value={values.units}
          onChange={(e) => set.units(e.target.value)}
          error={errors.units_per_dose}
        />
        <NumberField
          label={`Stock (${unit})`}
          value={values.stock}
          onChange={(e) => set.stock(e.target.value)}
          placeholder="Leave empty to not track"
          error={errors.stock}
        />
        <NumberField
          label="Refill threshold (days)"
          inputMode="numeric"
          step={undefined}
          value={values.threshold}
          onChange={(e) => set.threshold(e.target.value)}
          error={errors.refill_threshold_days}
        />
        <label>
          <input type="checkbox" checked={values.notify} onChange={(e) => set.notify(e.target.checked)} style={{ display: 'inline', width: 'auto' }} /> Remind me
        </label>
      </div>
    </details>
  )
}
