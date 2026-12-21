import { Link } from 'react-router-dom'
import { Row, RowGroup } from '../../components/layout'
import type { DoseEvent } from '../../lib/types'
import { timeText } from '../meds/summary'
import { timeLabel } from '../today/dayRange'
import type { PlannedDose } from './runout'
import StatusIcon from './StatusIcon'
import { dayHeading, PLANNED, shownStatus, STATUS } from './status'

const LAST = 'Last dose — refill needed'

/** The doses of the day picked in the month calendar: real rows, then planned ones. */
export default function PickedDay(props: {
  date: string
  doses: DoseEvent[]
  planned: PlannedDose[]
  names: Map<string, string>
  lastRowIds: Set<string>
  tz: string
  today: string
}) {
  const { date, doses, planned, names, lastRowIds, tz, today } = props
  const medLink = (id: string) => <Link to={`/history/${id}`}>{names.get(id)}</Link>
  return (
    <section aria-labelledby="picked-day" className="stack">
      <h3 id="picked-day">{dayHeading(date)}</h3>
      {doses.length + planned.length === 0 ? (
        <p className="muted">No doses on this day.</p>
      ) : (
        <RowGroup as="ul" className="history-list">
          {doses.map((d) => {
            const shown = shownStatus(d, tz, today)
            return (
              <Row
                key={d.id}
                as="li"
                name={
                  <>
                    {medLink(d.medication_id)} <span>{timeLabel(d.scheduled_for, tz)}</span> <StatusIcon status={shown} />{' '}
                    <span className={`status-${shown}`}>{STATUS[shown].label}</span>
                    {lastRowIds.has(d.id) && <strong className="last-dose"> {LAST}</strong>}
                  </>
                }
              />
            )
          })}
          {planned.map((p) => (
            <Row
              key={`${p.medId}-${p.time}`}
              as="li"
              name={
                <>
                  {medLink(p.medId)} <span>{timeText(p.time)}</span>{' '}
                  <span role="img" aria-label={PLANNED.label} className="status-icon dose-planned">
                    <PLANNED.Icon />
                  </span>{' '}
                  <span className="status-planned">{PLANNED.label}</span>
                  {p.last && <strong className="last-dose"> {LAST}</strong>}
                </>
              }
            />
          ))}
        </RowGroup>
      )}
    </section>
  )
}
