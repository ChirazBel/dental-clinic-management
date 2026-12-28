// @vitest-environment jsdom
/** Opening hours and closed days (T3.7). Synthetic data only. */
import { clinicDateKey, createI18n, type Language } from '@dcm/i18n';
import { addDays, weekOf, type Role } from '@dcm/shared';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppointmentView } from '../../shared/appointments';
import type { DcmBridge } from '../../shared/ipc';
import type { OpeningHours, PlannedClosureView, PlannedSeasonView } from '../../shared/opening';
import { App } from './App';
import { PreferencesProvider } from './lib/preferences';
import { SessionProvider } from './lib/session';
import { activeView, fail, installBridge, ok } from './test-bridge';

const TODAY = clinicDateKey(Date.now());
const DAY = [
  { from: '08:30', to: '13:00' },
  { from: '15:00', to: '18:00' },
];
const HOURS: OpeningHours = {
  mon: DAY,
  tue: DAY,
  wed: DAY,
  thu: DAY,
  fri: DAY,
  sat: [{ from: '08:30', to: '13:00' }],
  sun: [],
};
const CLOSURE: PlannedClosureView = {
  id: '01900000-0000-7000-8000-0000000000c1',
  from: TODAY,
  to: TODAY,
  reason: 'leave',
  label: 'Congé inventé',
  version: 1,
  booked: 2,
};

const SEASON: PlannedSeasonView = {
  id: '01900000-0000-7000-8000-0000000000d1',
  name: 'Ramadan inventé',
  from: TODAY,
  to: addDays(TODAY, 29),
  hours: { ...HOURS, mon: [{ from: '09:00', to: '14:00' }] },
  version: 2,
  outside: 3,
};

beforeEach(() => {
  document.documentElement.removeAttribute('dir');
});

async function open(
  path: string,
  prepare: (bridge: DcmBridge) => void = () => undefined,
  { role = 'administrator', language = 'en' }: { role?: Role; language?: Language } = {},
) {
  window.location.hash = `#${path}`;
  const view = activeView([role], { language, theme: 'light' });
  const bridge = installBridge(view);
  prepare(bridge);
  const i18n = await createI18n(language);
  render(
    <SessionProvider initial={view}>
      <PreferencesProvider i18n={i18n}>
        <App />
      </PreferencesProvider>
    </SessionProvider>,
  );
  return { bridge, user: userEvent.setup() };
}

describe('opening hours form', () => {
  const form = () => screen.findByRole('form', { name: 'Opening hours' });
  const day = async (name: string) => within(await form()).findByRole('group', { name });

  it('copies the first day to the others and saves the times as typed', async () => {
    const { bridge, user } = await open('/administration', (b) => {
      b.opening.saveHours = vi.fn(() => ok(null));
    });
    const monday = await day('Monday');
    await user.type(within(monday).getByLabelText('Opens'), '8h30');
    await user.type(within(monday).getByLabelText('Break from'), '13');
    await user.type(within(monday).getByLabelText('to'), '15');
    await user.type(within(monday).getByLabelText('Closes'), '18');
    await user.click(screen.getByRole('button', { name: /Copy the first open day/ }));
    await user.click(within(await form()).getByRole('button', { name: 'Save opening hours' }));
    expect(bridge.opening.saveHours).toHaveBeenCalledWith(null, { ...HOURS, sat: DAY });
    expect(await screen.findByText('Opening hours saved.')).toBeInTheDocument();
  });

  it('points at the day whose times are missing or impossible, and sends nothing', async () => {
    const { bridge, user } = await open('/administration', (b) => {
      b.opening.get = vi.fn(() => ok({ hours: HOURS, hoursVersion: 3, seasons: [], closures: [] }));
      b.opening.saveHours = vi.fn(() => fail('stale_version'));
    });
    const monday = await day('Monday');
    await user.clear(within(monday).getByLabelText('Break from'));
    await user.click(within(await form()).getByRole('button', { name: 'Save opening hours' }));
    expect(within(monday).getByRole('alert')).toHaveTextContent(/Enter opening and closing times/);
    expect(within(monday).getByLabelText('Opens')).toBeInvalid();
    expect(bridge.opening.saveHours).not.toHaveBeenCalled();

    // Corrected: the message goes away, and a refusal by the application is shown.
    await user.click(within(monday).getByRole('checkbox', { name: 'Monday' }));
    expect(within(monday).queryByRole('alert')).not.toBeInTheDocument();
    await user.click(within(await form()).getByRole('button', { name: 'Save opening hours' }));
    expect(bridge.opening.saveHours).toHaveBeenCalledWith(3, { ...HOURS, mon: [] });
    expect(await screen.findByText(/changed in the meantime/)).toBeInTheDocument();

    // Cancelling, as the message asks, shows the hours saved meanwhile and allows a new change.
    bridge.opening.get = vi.fn(() =>
      ok({ hours: { ...HOURS, sat: [] }, hoursVersion: 4, seasons: [], closures: [] }),
    );
    bridge.opening.saveHours = vi.fn(() => ok(null));
    await user.click(within(await form()).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByText(/changed in the meantime/)).not.toBeInTheDocument();
    await waitFor(async () =>
      expect(within(await day('Saturday')).getByRole('checkbox')).not.toBeChecked(),
    );
    await user.click(within(await form()).getByRole('button', { name: 'Save opening hours' }));
    expect(bridge.opening.saveHours).toHaveBeenCalledWith(4, { ...HOURS, sat: [] });
  });
});

describe('hours of a period', () => {
  const card = () => screen.findByTestId('seasons');

  it('adds one starting from the usual hours', async () => {
    const { bridge, user } = await open('/administration', (b) => {
      b.opening.get = vi.fn(() => ok({ hours: HOURS, hoursVersion: 1, seasons: [], closures: [] }));
      b.opening.addSeason = vi.fn(() => fail('season_overlap'));
    });
    await user.click(await within(await card()).findByRole('button', { name: 'Add a period' }));
    const form = await screen.findByRole('form', { name: 'Add a period' });
    const monday = within(within(form).getByRole('group', { name: 'Monday' }));
    expect(monday.getByLabelText('Opens')).toHaveValue('08:30');
    await user.clear(monday.getByLabelText('Break from'));
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    // Everything that is missing is pointed out at once, and nothing is sent.
    expect(within(form).getByLabelText('Name')).toBeInvalid();
    expect(within(form).getByLabelText('First day')).toBeInvalid();
    expect(monday.getByLabelText('Opens')).toBeInvalid();
    expect(bridge.opening.addSeason).not.toHaveBeenCalled();

    await user.type(within(form).getByLabelText('Name'), ' Ramadan ');
    await user.type(within(form).getByLabelText('First day'), '2027-02-08');
    await user.type(within(form).getByLabelText('Last day'), '2027-03-09');
    await user.clear(monday.getByLabelText('to'));
    await user.clear(monday.getByLabelText('Closes'));
    await user.type(monday.getByLabelText('Closes'), '14h');
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    const mon = [{ from: '08:30', to: '14:00' }];
    const expected = {
      name: 'Ramadan',
      from: '2027-02-08',
      to: '2027-03-09',
      hours: { ...HOURS, mon },
    };
    expect(bridge.opening.addSeason).toHaveBeenCalledWith(expected);
    // Refused: the form stays, with what was typed.
    expect(await within(form).findByText(/already covers some of these days/)).toBeVisible();
    bridge.opening.addSeason = vi.fn(() => ok(null));
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Hours of the period saved.')).toBeInTheDocument();
    expect(form).not.toBeInTheDocument();
    // The usual hours, on the same page, are not touched.
    expect(bridge.opening.saveHours).not.toHaveBeenCalled();
  });

  it('lists them with the appointments left outside, corrects the dates and removes one', async () => {
    const { bridge, user } = await open('/administration', (b) => {
      b.opening.seasons = vi.fn(() => ok([SEASON]));
      b.opening.updateSeason = vi.fn(() => ok(null));
      b.opening.removeSeason = vi.fn(() => ok(null));
    });
    const item = await within(await card()).findByRole('listitem');
    expect(item).toHaveTextContent('Ramadan inventé');
    expect(item).toHaveTextContent('3 upcoming appointments are outside these hours');
    await user.click(within(item).getByRole('button', { name: /Edit the period/ }));
    const form = screen.getByRole('form', { name: 'Edit the period: Ramadan inventé' });
    const last = within(form).getByLabelText('Last day');
    await user.clear(last);
    await user.type(last, addDays(SEASON.to, 1));
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    const { name, from, hours } = SEASON;
    expect(bridge.opening.updateSeason).toHaveBeenCalledWith(SEASON.id, 2, {
      name,
      from,
      to: addDays(SEASON.to, 1),
      hours,
    });
    await waitFor(() => expect(form).not.toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: /Remove the period: Ramadan/ }));
    expect(bridge.opening.removeSeason).toHaveBeenCalledWith(SEASON.id, 2);
  });
});

describe('closed days', () => {
  const card = () => screen.findByTestId('closures');

  it('lists them with the number of appointments booked, and removes one', async () => {
    const { bridge, user } = await open('/administration', (b) => {
      b.opening.closures = vi.fn(() => ok([CLOSURE]));
      b.opening.removeClosure = vi.fn(() => ok(null));
    });
    const item = await within(await card()).findByRole('listitem');
    expect(item).toHaveTextContent('Congé inventé');
    expect(item).toHaveTextContent('2 upcoming appointments are already booked');
    await user.click(within(item).getByRole('button', { name: /Remove the closure: Congé/ }));
    expect(bridge.opening.removeClosure).toHaveBeenCalledWith(CLOSURE.id, 1);
    expect(await screen.findByText('Closure removed.')).toBeInTheDocument();
  });

  it('adds a single day when the last day is left empty', async () => {
    const { bridge, user } = await open('/administration', (b) => {
      b.opening.addClosures = vi.fn(() => ok(null));
    });
    const add = await within(await card()).findByRole('button', { name: 'Add a closure' });
    await user.click(add);
    const form = screen.getByRole('form', { name: 'Add a closure' });
    await user.click(within(form).getByRole('button', { name: 'Add a closure' }));
    expect(within(form).getByLabelText('First day')).toBeInvalid();
    await user.type(within(form).getByLabelText('First day'), '2027-08-02');
    await user.click(within(form).getByRole('button', { name: 'Add a closure' }));
    expect(bridge.opening.addClosures).toHaveBeenCalledWith([
      { from: '2027-08-02', to: '2027-08-02', reason: 'leave', label: null },
    ]);
  });

  it('proposes the public holidays not entered yet, with dates that can be corrected', async () => {
    const year = Number(TODAY.slice(0, 4)) + 1;
    const { bridge, user } = await open('/administration', (b) => {
      const entered = `${year}-05-01`;
      b.opening.closures = vi.fn(() =>
        ok([{ ...CLOSURE, from: entered, to: entered, reason: 'labour' as const }]),
      );
      b.opening.addClosures = vi.fn(() => ok(null));
    });
    await user.click(await within(await card()).findByRole('button', { name: /public holidays/ }));
    const form = screen.getByRole('form', { name: 'Add public holidays' });
    await user.selectOptions(within(form).getByLabelText('Year'), String(year));
    expect(within(form).queryByRole('checkbox', { name: /Labour Day/ })).not.toBeInTheDocument();
    for (const box of within(form).getAllByRole('checkbox')) {
      if (!/Republic|Eid al-Fitr/.test(box.closest('li')!.textContent)) await user.click(box);
    }
    expect(within(form).getByRole('checkbox', { name: /Eid al-Fitr estimated/ })).toBeChecked();
    const last = within(form).getByLabelText<HTMLInputElement>('Eid al-Fitr, Last day');
    const later = addDays(last.value, 1);
    await user.clear(last);
    await user.type(last, later);
    await user.click(within(form).getByRole('button', { name: 'Add the chosen days' }));
    const [sent] = vi.mocked(bridge.opening.addClosures).mock.calls[0]!;
    expect(sent.map((c) => c.reason).sort()).toEqual(['eid_fitr', 'republic']);
    expect(sent.find((c) => c.reason === 'eid_fitr')!.to).toBe(later);
  });

  it('is not offered to other roles', async () => {
    const { bridge } = await open('/administration', undefined, { role: 'receptionist' });
    await waitFor(() => expect(screen.getByRole('main')).not.toBeEmptyDOMElement());
    expect(screen.queryByTestId('closures')).not.toBeInTheDocument();
    expect(bridge.opening.closures).not.toHaveBeenCalled();
  });
});

describe('calendar', () => {
  const calendar = (b: DcmBridge) => {
    b.appointments.practitioners = vi.fn(() =>
      ok([{ id: '01900000-0000-7000-8000-0000000000a1', displayName: 'Dr Alpha' }]),
    );
    b.opening.get = vi.fn(() =>
      ok({ hours: HOURS, hoursVersion: 1, seasons: [], closures: [CLOSURE] }),
    );
  };

  it('names the closed days and greys out what is closed', async () => {
    const { bridge, user } = await open('/appointments', calendar, { role: 'receptionist' });
    const grid = await screen.findByTestId('time-grid');
    const week = weekOf(TODAY);
    expect(bridge.opening.get).toHaveBeenCalledWith({ from: week[0], to: week[6] });
    const regions = within(grid).getAllByRole('region');
    const today = regions[week.indexOf(TODAY)]!;
    expect(within(today).getByRole('heading')).toHaveTextContent('Congé inventé');
    expect(today.querySelectorAll('[data-closed]')).toHaveLength(1);
    const other = regions[TODAY === week[0] ? 1 : 0]!;
    expect(other).toHaveTextContent('Open 08:30–13:00 · 15:00–18:00');
    // Before opening and during the break; the day drawn ends at closing time.
    expect(other.querySelectorAll('[data-closed]')).toHaveLength(2);
    await user.click(screen.getByRole('radio', { name: 'Month' }));
    expect(await screen.findByTestId('month-grid')).toHaveTextContent('Congé inventé');
  });

  it('shows the hours of the period on its days', async () => {
    const week = weekOf(TODAY);
    await open(
      '/appointments',
      (b) => {
        calendar(b);
        const evening = [{ from: '20:30', to: '23:00' }];
        const season = {
          ...SEASON,
          from: week[1]!,
          to: week[1]!,
          hours: { ...HOURS, tue: evening },
        };
        b.opening.get = vi.fn(() =>
          ok({ hours: HOURS, hoursVersion: 1, seasons: [season], closures: [] }),
        );
      },
      { role: 'receptionist' },
    );
    const grid = await screen.findByTestId('time-grid');
    const [monday, tuesday] = within(grid).getAllByRole('region');
    expect(monday).toHaveTextContent('Open 08:30–13:00 · 15:00–18:00');
    expect(tuesday).toHaveTextContent('Open 20:30–23:00');
  });

  it.each([
    [{ kind: 'closed_day' } as const, /closed on that day of the week/],
    [{ kind: 'outside_hours', periods: DAY } as const, /Outside the opening hours.*08:30–13:00/],
    [{ kind: 'closure', closure: CLOSURE } as const, /closed that day: Congé inventé/],
  ])('says why the clinic is closed before taking an appointment back', async (closed, text) => {
    const appointment: AppointmentView = {
      id: '01900000-0000-7000-8000-0000000000e1',
      patient: {
        id: '01900000-0000-7000-8000-0000000000b1',
        fileNumber: 'A-00001',
        lastName: 'Ben Exemple',
        firstName: 'Zoé',
        lastNameAr: null,
        firstNameAr: null,
        birthDate: null,
        phonePrimary: null,
      },
      practitioner: { id: '01900000-0000-7000-8000-0000000000a1', displayName: 'Dr Alpha' },
      type: null,
      startsAt: `${TODAY}T13:00:00.000Z`,
      endsAt: `${TODAY}T13:30:00.000Z`,
      status: 'cancelled',
      cancelReason: 'patient',
      notes: null,
      version: 2,
    };
    const { bridge, user } = await open(
      `/appointments/${appointment.id}`,
      (b) => {
        calendar(b);
        b.appointments.get = vi.fn(() => ok(appointment));
        b.appointments.setStatus = vi.fn(() =>
          ok({ status: 'confirm' as const, overlaps: [], closed }),
        );
      },
      { role: 'receptionist' },
    );
    await user.click(await screen.findByRole('button', { name: 'Set back to scheduled' }));
    const warning = await screen.findByTestId('booking-warning');
    expect(warning).toHaveTextContent(text);
    expect(warning).toHaveTextContent('Nothing has been saved yet.');
    expect(warning).not.toHaveTextContent(/already taken|same dentist/);
    await user.click(within(warning).getByRole('button'));
    expect(bridge.appointments.setStatus).toHaveBeenLastCalledWith(
      appointment.id,
      2,
      { status: 'scheduled' },
      { confirmed: true },
    );
  });
});
