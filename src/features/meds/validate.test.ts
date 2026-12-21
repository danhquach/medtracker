import { describe, expect, it } from 'vitest'
import { MED_TEXT_LIMITS, clip, limitHint, textLimitErrors, validateMed, type MedDraft, type ScheduleDraft } from './validate'

const med: MedDraft = { name: 'A', units_per_dose: '1', stock: '', refill_threshold_days: '7' }
const sch = (p: Partial<ScheduleDraft> = {}): ScheduleDraft => ({
  kind: 'daily', times: ['09:00'], weekdays: [], interval_days: '', start_date: '', end_date: '', ...p,
})
const errs = (m: Partial<MedDraft> = {}, s: ScheduleDraft[] = [sch()]) => Object.values(validateMed({ ...med, ...m }, s))

describe('validateMed', () => {
  it('accepts a valid med', () => expect(errs()).toEqual([]))
  it('requires a name', () => expect(errs({ name: '  ' })).toContain('Name is required'))
  it.each(['0', '-1', 'abc', ''])('rejects units_per_dose %j', (v) =>
    expect(errs({ units_per_dose: v }).join()).toMatch(/Amount per dose/))
  it.each(['-1', 'x'])('rejects stock %j', (v) => expect(errs({ stock: v }).join()).toMatch(/Stock/))
  it('allows stock 0 and empty', () => {
    expect(errs({ stock: '0' })).toEqual([])
    expect(errs({ stock: '' })).toEqual([])
  })
  it.each(['0', '', '1.5'])('rejects refill threshold %j', (v) =>
    expect(errs({ refill_threshold_days: v }).join()).toMatch(/Refill threshold/))
  it('daily and weekdays need a time', () => {
    expect(errs({}, [sch({ times: [] })]).join()).toMatch(/at least one time/)
    expect(errs({}, [sch({ kind: 'weekdays', weekdays: [1], times: [''] })]).join()).toMatch(/at least one time/)
  })
  it('weekdays needs a day', () =>
    expect(errs({}, [sch({ kind: 'weekdays' })]).join()).toMatch(/at least one day/))
  it('interval needs >=2 days and a start date', () => {
    const base = sch({ kind: 'interval', interval_days: '1', start_date: '2026-10-19' })
    expect(errs({}, [base]).join()).toMatch(/2 or more days/)
    expect(errs({}, [{ ...base, interval_days: '2', start_date: '' }]).join()).toMatch(/start date/i)
    expect(errs({}, [{ ...base, interval_days: '2' }])).toEqual([])
  })
  it('prn needs no times', () => expect(errs({}, [sch({ kind: 'prn', times: [] })])).toEqual([]))
  it('end date must not precede start date', () =>
    expect(errs({}, [sch({ start_date: '2026-10-20', end_date: '2026-10-19' })]).join()).toMatch(/End date/))
  it('rejects non-finite amounts and stock', () => {
    expect(errs({ units_per_dose: '1e999' }, [sch()]).join()).toMatch(/Amount per dose/)
    expect(errs({ stock: '1e999' }, [sch()]).join()).toMatch(/Stock/)
  })
  it('keys each error to its field, schedule fields by index', () =>
    expect(validateMed({ ...med, name: '' }, [sch(), sch({ kind: 'weekdays' })])).toEqual({
      name: 'Name is required',
      '1.weekdays': 'Pick at least one day',
    }))
})

describe('text length limits (MT-196)', () => {
  const long = (n: number) => 'x'.repeat(n)
  const errors = (m: Partial<MedDraft>, original?: Parameters<typeof validateMed>[2]) => validateMed({ ...med, ...m }, [sch()], original)

  it('keeps the limits at 100 / 50 / 1000', () => expect(MED_TEXT_LIMITS).toEqual({ name: 100, strength: 50, notes: 1000 }))
  it('accepts text exactly at the limits', () =>
    expect(errors({ name: long(100), strength: long(50), notes: long(1000) })).toEqual({}))
  it('counts the name after trim', () => expect(errors({ name: ` ${long(100)} ` })).toEqual({}))
  it('rejects one character over, per field', () => {
    expect(errors({ name: long(101) }).name).toBe('Name must be 100 characters or fewer')
    expect(errors({ strength: long(51) }).strength).toBe('Strength must be 50 characters or fewer')
    expect(errors({ notes: long(1001) }).notes).toBe('Notes must be 1000 characters or fewer')
  })
  it('allows an untouched over-limit field on edit but not a changed one', () => {
    const original = { name: long(120), strength: long(60), notes: long(1200) }
    expect(errors({ name: long(120), strength: long(60), notes: long(1200) }, original)).toEqual({})
    expect(errors({ name: long(121), strength: long(60), notes: long(1200) }, original)).toHaveProperty('name')
  })
  it('treats a null stored value as empty', () => expect(errors({ notes: long(1001) }, { notes: null })).toHaveProperty('notes'))
  it('clip cuts to the field limit', () => expect(clip('strength', long(80))).toBe(long(50)))
  it('limitHint shows only at the limit', () => {
    expect(limitHint('name', long(99))).toBeUndefined()
    expect(limitHint('name', long(100))).toBe('Up to 100 characters')
  })

  it('treats an untouched over-limit field with stray spaces as unchanged', () => {
    const long = 'x'.repeat(120)
    expect(textLimitErrors({ name: long }, { name: `${long} ` })).toEqual({})
  })

  it('clip never splits a character in two', () => {
    const s = 'x'.repeat(MED_TEXT_LIMITS.strength - 1) + '💊'
    expect(clip('strength', s)).toBe('x'.repeat(MED_TEXT_LIMITS.strength - 1))
  })
})
