import { useEffect, useState } from 'react';
import { useAuth } from '../context/useAuth.js';
import Mascot from '../components/Mascot.jsx';
import { sizeLabelWithMarker, PICKUP_WEEKDAY_LABELS } from '../constants.js';
import { todayKey, toDateKey, parseDateKey, shiftDateKey, formatDateKeyLong } from '../dateKeys.js';
// The day-picker calendar (SalesCalendarModal below) is styled with the pickup calendar's own classes.
import '../components/PickupScheduleModal.css';
import './Sales.css';

const TABS = [
  { value: 'today', label: 'Today' },
  { value: 'week', label: 'This Week' },
  { value: 'month', label: 'Monthly' },
  { value: 'year', label: 'Yearly' },
  { value: 'total', label: 'Total' },
];

// Tabs that fetch real data from /api/sales (every tab in TABS). A tab left
// out of this list would still render, but show a "Coming soon." placeholder
// — supporting it is just a matter of adding it here and handling that
// period on the backend.
const SUPPORTED_TABS = ['today', 'week', 'month', 'year', 'total'];

// Fills in "No sales yet ___." when a supported tab's fetch comes back empty.
const PERIOD_LABELS = { today: 'today', week: 'this week', month: 'this month', year: 'this year', total: 'at all' };

// 'month' and 'year' need extra query params (see backend/index.js's
// /api/sales), and so does a past day on the Today tab — every other
// supported period is always relative to "now". Today itself is left to the
// server's own idea of "today" rather than sending the browser's date.
function salesUrlFor(tab, monthYear, yearValue, dayKey) {
  if (tab === 'today' && dayKey !== todayKey()) return `/api/sales?period=day&date=${dayKey}`;
  if (tab === 'month') return `/api/sales?period=month&year=${monthYear.year}&month=${monthYear.month}`;
  if (tab === 'year') return `/api/sales?period=year&year=${yearValue}`;
  return `/api/sales?period=${tab}`;
}

// { year, month (1-12) } -> "July 2026", for the Monthly tab's header.
function formatMonthYear({ year, month }) {
  return new Date(year, month - 1, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
}

// 'YYYY-MM-DD' -> "Sunday, Jul 20", for the week tab's day headings.
function formatDayLabel(dateStr) {
  const [year, month, day] = dateStr.split('-').map(Number);
  return new Date(year, month - 1, day).toLocaleDateString(undefined, {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
  });
}

// (day.date strings and dateKeys.js's todayKey() share the same 'YYYY-MM-DD'
// local-date format, so a plain string comparison tells a not-yet-happened
// day apart from today/past days without any Date-object timezone juggling.)

// The revenue figure, external-sales note, and Items Sold/Cookie Flavors
// dropdowns — shared by the top-level period total and, on the week tab,
// each individual day's section below it.
function SalesBreakdown({ data }) {
  return (
    <>
      <p className="sales-revenue">${data.totalRevenue.toFixed(2)}</p>
      {data.externalRevenue > 0 && (
        <p className="sales-revenue-note">*${data.externalRevenue.toFixed(2)} from external sales</p>
      )}

      <details className="sales-dropdown">
        <summary className="sales-section-title">Items Sold</summary>
        {data.itemsSold.length === 0 ? (
          <p className="empty-cart">No items sold yet.</p>
        ) : (
          <ol className="sales-rank-list">
            {data.itemsSold.map((item) => (
              <li key={`${item.flavor}|${sizeLabelWithMarker(item)}`}>
                <span>
                  {item.flavor} ({sizeLabelWithMarker(item)})
                </span>
                <span className="sales-rank-fill" aria-hidden="true" />
                <span>
                  {item.qty} sold (${item.revenue.toFixed(2)})
                </span>
              </li>
            ))}
          </ol>
        )}
      </details>

      <details className="sales-dropdown">
        <summary className="sales-section-title">Cookie Flavors</summary>
        {data.flavorsSold.length === 0 ? (
          <p className="empty-cart">No items sold yet.</p>
        ) : (
          <ol className="sales-rank-list">
            {data.flavorsSold.map((f) => (
              <li key={f.flavor}>
                <span>{f.flavor}</span>
                <span className="sales-rank-fill" aria-hidden="true" />
                <span>{f.cookies} cookies</span>
              </li>
            ))}
          </ol>
        )}
      </details>
    </>
  );
}

// The business's first year of operation — the dropdown's floor. Its
// ceiling is always the real current year (computed at render time, not a
// fixed number), so each new calendar year appears in the dropdown on its
// own, with no code change needed.
const BUSINESS_START_YEAR = 2025;

// Shared by MonthNav and YearNav below — a plain year dropdown spanning
// BUSINESS_START_YEAR through the real current year, with the real current
// year bolded/labeled so it's easy to spot again after paging away with
// the arrows. `pushRight` is for YearNav, where this is the only select in
// the row (MonthNav's month select already carries the push-right margin).
function YearSelect({ year, currentYear, onSelect, pushRight = false }) {
  return (
    <select
      className={'sales-year-select' + (pushRight ? ' sales-year-select--push-right' : '')}
      aria-label="Year"
      value={year}
      onChange={(e) => onSelect(Number(e.target.value))}
    >
      {Array.from({ length: currentYear - BUSINESS_START_YEAR + 1 }, (_, i) => BUSINESS_START_YEAR + i).map((y) => (
        <option key={y} value={y} style={y === currentYear ? { fontWeight: 'bold' } : undefined}>
          {y}
          {y === currentYear ? ' (Current)' : ''}
        </option>
      ))}
    </select>
  );
}

// Arrows step one month at a time and can freely cross into any year on
// their own; the year dropdown is the direct way to jump years. Both
// dropdowns bold/label the real current month or year so it's easy to spot
// again after paging away with the arrows.
function MonthNav({ monthYear, onShift, onSelect }) {
  const now = new Date();
  const currentYear = now.getFullYear();
  const currentMonth = now.getMonth() + 1;

  return (
    <div className="sales-month-nav">
      <button type="button" className="sales-month-arrow" onClick={() => onShift(-1)} aria-label="Previous month">
        ◀
      </button>
      <span className="sales-month-label">{formatMonthYear(monthYear)}</span>
      <button type="button" className="sales-month-arrow" onClick={() => onShift(1)} aria-label="Next month">
        ▶
      </button>
      <select
        className="sales-month-select"
        value={monthYear.month}
        onChange={(e) => onSelect({ year: monthYear.year, month: Number(e.target.value) })}
      >
        {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => {
          const isRealCurrent = m === currentMonth && monthYear.year === currentYear;
          return (
            <option key={m} value={m} style={isRealCurrent ? { fontWeight: 'bold' } : undefined}>
              {new Date(currentYear, m - 1, 1).toLocaleDateString(undefined, { month: 'long' })}
              {isRealCurrent ? ' (Current)' : ''}
            </option>
          );
        })}
      </select>
      <YearSelect
        year={monthYear.year}
        currentYear={currentYear}
        onSelect={(year) => onSelect({ year, month: monthYear.month })}
      />
    </div>
  );
}

// Yearly tab's equivalent of MonthNav — arrows step one year at a time,
// the dropdown jumps directly (same bounded range/highlight as MonthNav's).
function YearNav({ year, onShift, onSelect }) {
  const currentYear = new Date().getFullYear();

  return (
    <div className="sales-month-nav">
      <button type="button" className="sales-month-arrow" onClick={() => onShift(-1)} aria-label="Previous year">
        ◀
      </button>
      <span className="sales-month-label">{year}</span>
      <button type="button" className="sales-month-arrow" onClick={() => onShift(1)} aria-label="Next year">
        ▶
      </button>
      <YearSelect year={year} currentYear={currentYear} onSelect={onSelect} pushRight />
    </div>
  );
}

// The first day the Today tab can look back to: the start of the business's
// first year, the same floor as the year dropdowns.
const FIRST_DAY_KEY = `${BUSINESS_START_YEAR}-01-01`;

function CalendarIcon() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="3" y="5" width="18" height="16" rx="2" />
      <path d="M3 10h18M8 3v4M16 3v4" />
    </svg>
  );
}

// A pop-up month calendar for choosing which day's sales to look at (and add
// to). It looks like the pickup calendar (it uses that calendar's own styles),
// plus a year dropdown at the top right. It always opens on the current month.
// Today and earlier days can be picked, back to FIRST_DAY_KEY; days that
// haven't happened yet can't.
function SalesCalendarModal({ selectedKey, onSelect, onClose }) {
  const now = new Date();
  const currentMonth = new Date(now.getFullYear(), now.getMonth(), 1);
  const firstMonth = parseDateKey(FIRST_DAY_KEY);
  const [viewedMonth, setViewedMonth] = useState(currentMonth);
  const today = todayKey();

  const canGoPrevMonth = viewedMonth.getTime() > firstMonth.getTime();
  const canGoNextMonth = viewedMonth.getTime() < currentMonth.getTime();

  function shiftMonth(delta) {
    setViewedMonth((m) => new Date(m.getFullYear(), m.getMonth() + delta, 1));
  }

  // Keeps the month being viewed where it can, but never goes past this month.
  function selectYear(year) {
    const next = new Date(year, viewedMonth.getMonth(), 1);
    setViewedMonth(next.getTime() > currentMonth.getTime() ? currentMonth : next);
  }

  const daysInMonth = new Date(viewedMonth.getFullYear(), viewedMonth.getMonth() + 1, 0).getDate();
  const dayCells = [
    ...Array(viewedMonth.getDay()).fill(null),
    ...Array.from({ length: daysInMonth }, (_, i) => new Date(viewedMonth.getFullYear(), viewedMonth.getMonth(), i + 1)),
  ];

  return (
    <div className="pickup-schedule-overlay" onClick={onClose}>
      <div className="pickup-schedule-modal" onClick={(e) => e.stopPropagation()}>
        <div className="sales-calendar-title-row">
          <h2>Choose a Day</h2>
          <YearSelect year={viewedMonth.getFullYear()} currentYear={now.getFullYear()} onSelect={selectYear} />
        </div>

        <div className="pickup-schedule-calendar-header">
          <button
            type="button"
            className="pickup-schedule-month-nav"
            onClick={() => shiftMonth(-1)}
            disabled={!canGoPrevMonth}
            aria-label="Previous month"
          >
            ◀
          </button>
          <span className="pickup-schedule-month-label">
            {formatMonthYear({ year: viewedMonth.getFullYear(), month: viewedMonth.getMonth() + 1 })}
          </span>
          <button
            type="button"
            className="pickup-schedule-month-nav"
            onClick={() => shiftMonth(1)}
            disabled={!canGoNextMonth}
            aria-label="Next month"
          >
            ▶
          </button>
        </div>

        <div className="pickup-schedule-weekdays">
          {PICKUP_WEEKDAY_LABELS.map((label) => (
            <span key={label} className="pickup-schedule-weekday">
              {label}
            </span>
          ))}
        </div>

        <div className="pickup-schedule-grid">
          {dayCells.map((date, i) => {
            if (!date) return <span key={`blank-${i}`} />;
            const key = toDateKey(date);
            const selectable = key >= FIRST_DAY_KEY && key <= today;
            return (
              <button
                type="button"
                key={key}
                className={
                  'pickup-schedule-day' +
                  (key === selectedKey ? ' pickup-schedule-day--selected' : '') +
                  (!selectable ? ' pickup-schedule-day--disabled' : '') +
                  (key === today ? ' sales-calendar-day--today' : '')
                }
                disabled={!selectable}
                onClick={() => onSelect(key)}
              >
                {date.getDate()}
              </button>
            );
          })}
        </div>

        <div className="pickup-schedule-actions">
          <button type="button" className="pickup-schedule-cancel-btn" onClick={onClose}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}

// A single dollar-amount input for a sale made outside the site (in person,
// a market, etc.) — no items/flavors, it only ever affects the revenue
// total, so there's nothing else to ask for here.
//
// Two steps: type the amount, then confirm it. Nothing is sent to the server
// (so nothing is added to any total) until the second step's Confirm button.
//
// `dayLabel` is null for today. When the Today tab is looking at an earlier
// day it is that day written out ("Sunday, December 7, 2026"): the sale goes
// to that day, so both steps say so.
function AddSaleModal({ dayLabel, isSaving, error, onSubmit, onClose }) {
  const [amount, setAmount] = useState('');
  const [step, setStep] = useState('enter');
  const [amountError, setAmountError] = useState('');

  // Step one: check the amount, then show it back for confirmation. The
  // server rejects bad amounts too; this just stops the confirm screen from
  // ever asking about "$0.00" or a blank.
  function handleContinue(e) {
    e.preventDefault();
    const value = Number(amount);
    if (!Number.isFinite(value) || value <= 0) {
      setAmountError('Enter an amount greater than $0.');
      return;
    }
    setAmountError('');
    setStep('confirm');
  }

  // Step two. The next screen deliberately has no autofocused button: pressing
  // Enter twice in a row after typing the amount must not add the sale.
  function handleConfirm(e) {
    e.preventDefault();
    onSubmit(amount);
  }

  return (
    <div className="sales-modal-overlay" onClick={onClose}>
      <div className="sales-modal" onClick={(e) => e.stopPropagation()}>
        {step === 'enter' ? (
          <>
            <h2>Add External Sale</h2>
            {dayLabel && <p className="sales-modal-day">For {dayLabel}</p>}
            <form onSubmit={handleContinue}>
              <label className="sales-modal-label">
                Amount
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  className="sales-modal-input"
                  value={amount}
                  onChange={(e) => {
                    setAmount(e.target.value);
                    setAmountError('');
                  }}
                  placeholder="0.00"
                  autoFocus
                />
              </label>
              {amountError && <p className="sales-modal-error">{amountError}</p>}
              <div className="sales-modal-actions">
                <button type="button" className="sales-modal-cancel-btn" onClick={onClose}>
                  Cancel
                </button>
                <button type="submit" className="sales-modal-submit-btn">
                  Add Sale
                </button>
              </div>
            </form>
          </>
        ) : (
          <>
            <h2>Confirm External Sale</h2>
            <form onSubmit={handleConfirm}>
              <p className="sales-modal-confirm-text">
                Add <strong>${Number(amount).toFixed(2)}</strong> as an external sale{' '}
                {dayLabel ? (
                  <>
                    to <strong>{dayLabel}</strong>?
                  </>
                ) : (
                  'to your sales total?'
                )}
              </p>
              <p className="sales-modal-confirm-note">
                {dayLabel
                  ? 'It counts toward that day, its week, its month, its year and the overall total.'
                  : 'It counts toward today, this week, this month, this year and the overall total.'}
              </p>
              {error && <p className="sales-modal-error">{error}</p>}
              <div className="sales-modal-actions">
                <button type="button" className="sales-modal-cancel-btn" onClick={() => setStep('enter')} disabled={isSaving}>
                  Back
                </button>
                <button type="submit" className="sales-modal-submit-btn" disabled={isSaving}>
                  {isSaving ? 'Adding…' : 'Confirm'}
                </button>
              </div>
            </form>
          </>
        )}
      </div>
    </div>
  );
}

function Sales() {
  const { isAuthenticated, user, getIdToken } = useAuth();
  const [tab, setTab] = useState('today');
  const [monthYear, setMonthYear] = useState(() => {
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() + 1 };
  });
  const [yearValue, setYearValue] = useState(() => new Date().getFullYear());
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  // The day the Today tab is showing: today, or an earlier day picked with
  // Previous Day or the calendar. Sales added while looking at an earlier day
  // go to that day.
  const [dayKey, setDayKey] = useState(todayKey);
  const [isCalendarOpen, setIsCalendarOpen] = useState(false);
  const [isSaleModalOpen, setIsSaleModalOpen] = useState(false);
  const [saleSaving, setSaleSaving] = useState(false);
  const [saleError, setSaleError] = useState('');

  const isStaff = isAuthenticated && user.role === 'staff';
  const viewingToday = dayKey === todayKey();

  function shiftMonth(delta) {
    setMonthYear(({ year, month }) => {
      const total = (year * 12 + (month - 1)) + delta;
      return { year: Math.floor(total / 12), month: (total % 12) + 1 };
    });
  }

  function shiftYear(delta) {
    setYearValue((year) => year + delta);
  }

  useEffect(() => {
    if (!isStaff || !SUPPORTED_TABS.includes(tab)) return;
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const token = await getIdToken();
        const res = await fetch(salesUrlFor(tab, monthYear, yearValue, dayKey), {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        const result = await res.json();
        if (!cancelled) setData(res.ok ? result : null);
      } catch {
        if (!cancelled) setData(null);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isStaff, tab, monthYear, yearValue, dayKey]);

  async function handleAddSale(rawAmount) {
    const amount = Number(rawAmount);
    if (!Number.isFinite(amount) || amount <= 0) {
      setSaleError('Enter an amount greater than $0.');
      return;
    }
    setSaleSaving(true);
    setSaleError('');
    try {
      const token = await getIdToken();
      const res = await fetch('/api/sales/external', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token && { Authorization: `Bearer ${token}` }),
        },
        // An earlier day names itself; today is left to the server's clock.
        body: JSON.stringify({ amount, ...(!viewingToday && { date: dayKey }) }),
      });
      const result = await res.json();
      if (!res.ok) {
        setSaleError(result.error || 'Failed to add sale.');
        return;
      }
      setIsSaleModalOpen(false);
      // The sale just recorded is stamped with now, so it always falls
      // within today/this week/Total, and within the Monthly/Yearly tabs
      // only when actually parked on the real current month/year — not
      // some other period being paged through.
      const now = new Date();
      const isCurrentMonthView =
        tab === 'month' && monthYear.year === now.getFullYear() && monthYear.month === now.getMonth() + 1;
      const isCurrentYearView = tab === 'year' && yearValue === now.getFullYear();
      if (tab === 'today' || tab === 'week' || tab === 'total' || isCurrentMonthView || isCurrentYearView) {
        setLoading(true);
        const token2 = await getIdToken();
        const refreshed = await fetch(salesUrlFor(tab, monthYear, yearValue, dayKey), {
          headers: token2 ? { Authorization: `Bearer ${token2}` } : {},
        });
        const refreshedData = await refreshed.json();
        setData(refreshed.ok ? refreshedData : null);
        setLoading(false);
      }
    } catch {
      setSaleError('Failed to add sale.');
    } finally {
      setSaleSaving(false);
    }
  }

  if (!isStaff) {
    return (
      <div className="sales-page">
        <div className="page-mascot">
          <Mascot />
        </div>
        <p className="staff-access-note">Staff access required.</p>
      </div>
    );
  }

  return (
    <div className="sales-page">
      <div className="page-mascot">
        <Mascot />
      </div>
      <h1>Sales</h1>

      <div className="sales-toolbar">
        <div className="sales-tabs">
          {TABS.map((t) => (
            <button
              key={t.value}
              type="button"
              className={'sales-tab' + (tab === t.value ? ' sales-tab--active' : '')}
              onClick={() => {
                setTab(t.value);
                // Pressing Today always brings back today, even from an earlier day.
                if (t.value === 'today') setDayKey(todayKey());
              }}
            >
              {t.label}
            </button>
          ))}
        </div>
        {tab === 'today' && (
          <button type="button" className="sales-add-btn" onClick={() => setIsSaleModalOpen(true)}>
            + Add Sale
          </button>
        )}
      </div>

      {tab === 'month' && <MonthNav monthYear={monthYear} onShift={shiftMonth} onSelect={setMonthYear} />}
      {tab === 'year' && <YearNav year={yearValue} onShift={shiftYear} onSelect={setYearValue} />}

      {tab === 'today' && (
        <div className="sales-day-bar">
          <div className="sales-day-nav">
            <button
              type="button"
              className="sales-day-step-btn"
              onClick={() => setDayKey((key) => shiftDateKey(key, -1))}
              disabled={dayKey <= FIRST_DAY_KEY}
            >
              <span aria-hidden="true">◀</span> Previous Day
            </button>
            {/* Only once an earlier day is showing: there is nothing after today to go forward to. */}
            {!viewingToday && (
              <button
                type="button"
                className="sales-day-step-btn"
                onClick={() => setDayKey((key) => shiftDateKey(key, 1))}
              >
                Next Day <span aria-hidden="true">▶</span>
              </button>
            )}
          </div>
          <div className="sales-day-picker">
            <button
              type="button"
              className="sales-calendar-btn"
              onClick={() => setIsCalendarOpen(true)}
              aria-label="Choose a day from the calendar"
            >
              <CalendarIcon />
            </button>
            <span className="sales-day-date">{formatDateKeyLong(dayKey)}</span>
          </div>
        </div>
      )}

      {!SUPPORTED_TABS.includes(tab) ? (
        <p className="empty-cart">Coming soon.</p>
      ) : loading ? (
        <p className="empty-cart">Loading...</p>
      ) : !data ? (
        <p className="empty-cart">
          {tab === 'today' && !viewingToday ? 'No sales found for this day.' : `No sales yet ${PERIOD_LABELS[tab]}.`}
        </p>
      ) : (tab === 'month' || tab === 'year') && data.totalRevenue === 0 ? (
        <>
          <p className="sales-revenue">N/A</p>
          <p className="sales-revenue-note">No sales data</p>
        </>
      ) : (
        <>
          <SalesBreakdown data={data} />

          {tab === 'week' &&
            data.days?.map((day) => (
              <div key={day.date} className="sales-day-section">
                <h2 className="sales-day-heading">{formatDayLabel(day.date)}</h2>
                {day.date > todayKey() ? (
                  <>
                    <p className="sales-revenue">N/A</p>
                    <p className="sales-revenue-note">No sales data</p>
                  </>
                ) : (
                  <SalesBreakdown data={day} />
                )}
              </div>
            ))}
        </>
      )}

      {isCalendarOpen && (
        <SalesCalendarModal
          selectedKey={dayKey}
          onSelect={(key) => {
            setDayKey(key);
            setIsCalendarOpen(false);
          }}
          onClose={() => setIsCalendarOpen(false)}
        />
      )}

      {isSaleModalOpen && (
        <AddSaleModal
          dayLabel={viewingToday ? null : formatDateKeyLong(dayKey)}
          isSaving={saleSaving}
          error={saleError}
          onSubmit={handleAddSale}
          onClose={() => {
            setIsSaleModalOpen(false);
            setSaleError('');
          }}
        />
      )}
    </div>
  );
}

export default Sales;
