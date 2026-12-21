import type { Product } from '../dinLookup/types'
import { Notice } from '../../components/layout'

/** A form filled from a DIN/NPN match, with the values as filled. */
export type LabelFill = Pick<Product, 'number' | 'kind' | 'discontinued'> & {
  filled: { name: string; strength: string; form: string }
  /** The number was read from a label photo (MT-105). */
  viaScan: boolean
}

/** The warning shown above the form (new meds only); empty until a match fills the form. */
export function LabelFillNotice({ labelFill }: { labelFill: LabelFill | null }) {
  return (
    <Notice tone="warning">
      {labelFill && (
        <>
          <strong className="label-fill-warn">⚠️ Check every detail against your label before saving.</strong>
          <span className="label-fill-from">
            Filled from {labelFill.kind} <span className="label-number">{labelFill.number}</span>
          </span>
          <ul className="label-fill-notes">
            <li>The number or the product details may be wrong or out of date.</li>
            {labelFill.discontinued && <li>This product is marked discontinued by Health Canada.</li>}
            {labelFill.viaScan && <li>The number was read by the camera, so compare the digits with the label too.</li>}
          </ul>
        </>
      )}
    </Notice>
  )
}

/** The "I've checked" tick that gates Save after a fill. */
export function LabelCheck({
  checked,
  needsTick,
  onChange,
  hintId,
}: {
  checked: boolean
  needsTick: boolean
  onChange: (checked: boolean) => void
  hintId: string
}) {
  return (
    <div className={needsTick ? 'label-check needs-tick' : 'label-check'}>
      <label>
        <input
          type="checkbox"
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
          aria-describedby={needsTick ? hintId : undefined}
        />
        <span>I've checked these details against the label.</span>
      </label>
      {needsTick && (
        <p id={hintId} className="muted hint">
          Tick to confirm before saving
        </p>
      )}
    </div>
  )
}
