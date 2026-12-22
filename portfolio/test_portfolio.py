import unittest
from datetime import date, timedelta

from portfolio import summarise


def investments(total_pct, holdings, news=None):
    return {
        'fetched_at': '2026-11-27T22:00:08+00:00',
        'total': {'value_gbp': 1000.0, 'day_change_gbp': 4.0, 'day_change_pct': total_pct},
        'accounts': [{'name': 'A', 'value_gbp': 1000.0, 'holdings': holdings}],
        'news': {'items': news or []},
    }


def holding(name, pct, value=100.0):
    return {'name': name, 'value_gbp': value, 'day_change_pct': pct, 'units': 3, 'price': 1.0}


NO_HISTORY = {'accounts': []}


class Summarise(unittest.TestCase):
    def test_keeps_only_percentages_never_money(self):
        out = summarise(investments(0.41, [holding('Global All Cap Index Fund Acc', 0.5)]),
                        NO_HISTORY)
        text = repr(out)
        self.assertNotIn('value_gbp', text)
        self.assertNotIn('day_change_gbp', text)
        self.assertNotIn('units', text)
        self.assertNotIn('999', text)
        self.assertEqual(out['total']['day_change_pct'], 0.41)

    def test_writes_only_the_figures_the_screen_shows(self):
        out = summarise(investments(0.41, []), NO_HISTORY)
        self.assertEqual(sorted(out), ['accounts', 'fetched_at', 'headline', 'movers', 'total'])

    def test_movers_are_named_shortly_biggest_first_and_skip_empty_holdings(self):
        out = summarise(investments(0, [
            holding('Global Bond Index GBP H Acc', 0.1),
            holding('FTSE China ETF GBP', -3.2),
            holding('MSCI China A ETF USD Acc GBP', -9.0, value=0.0),
            holding('Rocket Company Class A', 1.5),
        ]), NO_HISTORY)
        self.assertEqual(out['movers'], [
            {'name': 'China', 'day_change_pct': -3.2},
            {'name': 'Rockets', 'day_change_pct': 1.5},
            {'name': 'Bonds', 'day_change_pct': 0.1},
        ])

    def test_holdings_with_the_same_short_name_merge_by_value(self):
        out = summarise(investments(0, [
            holding('Global All Cap Index Fund Acc', 1.0, value=100.0),
            holding('Global All Cap Index ETF USD Acc GBP', 2.0, value=300.0),
        ]), NO_HISTORY)
        self.assertEqual(out['movers'], [{'name': 'Global', 'day_change_pct': 1.75}])

    def test_headline_is_the_first_news_title_or_none(self):
        out = summarise(investments(0, [], news=[{'title': 'China tech sell-off'}, {'title': 'x'}]),
                        NO_HISTORY)
        self.assertEqual(out['headline'], 'China tech sell-off')
        self.assertIsNone(summarise(investments(0, []), NO_HISTORY)['headline'])

    def test_carries_when_the_snapshot_was_fetched(self):
        out = summarise(investments(0, []), NO_HISTORY)
        self.assertEqual(out['fetched_at'], '2026-11-27T22:00:08+00:00')


# --- The week, the month, today and all time, per account -------------------------------------------------
# Made-up figures throughout. 23 November 2026 is a Monday; the Friday before it is 20 November.

ACCOUNT_NAMES = ('Alex ISA', 'Alex SIPP', 'Sam SIPP', 'Example Ltd trading account')


def points(start, indices, value=1000.0):
    """Daily points from `start`, one per calendar day, every one with the same made-up value."""
    first = date.fromisoformat(start)
    return [{'date': (first + timedelta(days=i)).isoformat(), 'value_gbp': value, 'deposits_gbp': value,
             'twr_index': v} for i, v in enumerate(indices)]


def snapshot(fetched_at, accounts, total_day=0.0, total_gain=0.0):
    """accounts: {name: (day_change_pct, gain_pct)} or {name: (day_change_pct, gain_pct, value)}."""
    return {
        'fetched_at': fetched_at,
        'total': {'value_gbp': 12345.6, 'day_change_gbp': 7.8, 'day_change_pct': total_day,
                  'cost_gbp': 9876.5, 'gain_gbp': 2469.1, 'gain_pct': total_gain},
        'accounts': [{'name': name, 'value_gbp': (figures + (4321.0,))[2], 'cash_gbp': 12.3, 'cost_gbp': 3210.0,
                      'gain_gbp': 1111.0, 'day_change_gbp': 3.2, 'day_change_pct': figures[0], 'gain_pct': figures[1],
                      'holdings': []}
                     for name, figures in accounts.items()],
        'news': {'items': []},
    }


def histories(accounts):
    """accounts: {name: points}."""
    return {'accounts': [{'name': n, 'points': p} for n, p in accounts.items()]}


def row(out, name):
    return next(a for a in out['accounts'] if a['name'] == name)


# Friday 20 Nov to Sunday 29 Nov: the index closes at 100 on the Friday before the week, then
# 101, 102, 102 (flat), 104, 105 on the Friday, flat over the weekend.
WEEK = [100, 100, 100, 101, 102, 102, 104, 105, 105, 105]


class Week(unittest.TestCase):
    def test_on_a_monday_the_week_is_the_day(self):
        h = histories({'Alex ISA': points('2026-11-20', WEEK + [106.5])})  # to Monday 30th, intraday
        out = summarise(snapshot('2026-11-30T14:00:00+00:00', {'Alex ISA': (0.7, 9.0)}), h)
        self.assertEqual(row(out, 'ISA')['week_change_pct'], 0.7)

    def test_mid_week_chains_the_live_day_move_onto_the_close_before_today(self):
        # Thursday 26th at 14:00: Wednesday closed at 102 against Friday's 100. Thursday's own
        # point (an intraday 104) gives way to the live day move, the figure under Today.
        h = histories({'Alex ISA': points('2026-11-20', WEEK[:7])})
        out = summarise(snapshot('2026-11-26T14:00:00+00:00', {'Alex ISA': (1.0, 9.0)}), h)
        self.assertAlmostEqual(row(out, 'ISA')['week_change_pct'], 3.02, places=4)  # 1.02 * 1.01

    def test_mid_week_before_the_history_has_today(self):
        h = histories({'Alex ISA': points('2026-11-20', WEEK[:6])})  # ends Wednesday
        out = summarise(snapshot('2026-11-26T09:00:00+00:00', {'Alex ISA': (1.0, 9.0)}), h)
        self.assertAlmostEqual(row(out, 'ISA')['week_change_pct'], 3.02, places=4)

    def test_over_the_weekend_the_week_stays_at_fridays_close(self):
        # The investments feed runs on weekdays only: Friday's 22:00 snapshot stands all weekend.
        h = histories({'Alex ISA': points('2026-11-20', WEEK[:8])})
        friday = summarise(snapshot('2026-11-27T22:00:08+00:00', {'Alex ISA': (0.96, 9.0)}), h)
        self.assertAlmostEqual(row(friday, 'ISA')['week_change_pct'], 5.0, places=2)  # 1.04 * 1.0096
        # A snapshot dated at the weekend counts as Friday's: its day move is the last close's.
        h = histories({'Alex ISA': points('2026-11-20', WEEK)})
        saturday = summarise(snapshot('2026-11-28T10:00:00+00:00', {'Alex ISA': (0.96, 9.0)}), h)
        self.assertEqual(row(saturday, 'ISA')['week_change_pct'], row(friday, 'ISA')['week_change_pct'])

    def test_an_account_whose_history_starts_this_week_counts_from_its_first_point(self):
        # The company account opened on Tuesday 24th; Thursday 26th, Wednesday closed 2% up.
        h = histories({'Example Ltd trading account': points('2026-11-24', [1.0, 1.02])})
        out = summarise(snapshot('2026-11-26T14:00:00+00:00', {'Example Ltd trading account': (0.5, 2.0)}), h)
        self.assertAlmostEqual(row(out, 'Company')['week_change_pct'], 2.51, places=4)  # 1.02 * 1.005
        # Opened today: the week so far is the day.
        h = histories({'Example Ltd trading account': points('2026-11-26', [1.0])})
        out = summarise(snapshot('2026-11-26T14:00:00+00:00', {'Example Ltd trading account': (0.5, 0.5)}), h)
        self.assertEqual(row(out, 'Company')['week_change_pct'], 0.5)

    def test_the_total_week_weights_each_account_by_its_value_at_the_start_of_the_week(self):
        isa = points('2026-11-20', [100, 100, 100, 102], value=300.0)  # to Monday: +2%
        sipp = points('2026-11-20', [100, 100, 100, 98], value=100.0)  # to Monday: -2%
        new = points('2026-11-23', [1.0], value=500.0)  # opened on the Monday: no weight
        h = histories({'Alex ISA': isa[:3] + [dict(isa[3], value_gbp=999.0)], 'Alex SIPP': sipp,
                       'Example Ltd trading account': new})
        out = summarise(snapshot('2026-11-24T09:00:00+00:00', {
            'Alex ISA': (0.0, 1.0), 'Alex SIPP': (0.0, 1.0), 'Example Ltd trading account': (9.0, 9.0)}), h)
        self.assertAlmostEqual(out['total']['week_change_pct'], 1.0, places=4)  # (300 * 2 - 100 * 2) / 400

    def test_an_account_without_history_has_no_week_and_leaves_the_total_alone(self):
        h = histories({'Alex ISA': points('2026-11-20', [100, 100, 100, 101])})
        out = summarise(snapshot('2026-11-24T09:00:00+00:00', {'Alex ISA': (0.0, 1.0), 'Sam SIPP': (2.0, 3.0)}), h)
        self.assertIsNone(row(out, 'SIPP')['week_change_pct'])
        self.assertAlmostEqual(out['total']['week_change_pct'], 1.0, places=4)

    def test_no_week_at_all_without_any_history(self):
        out = summarise(snapshot('2026-11-24T09:00:00+00:00', {'Alex ISA': (0.0, 1.0)}), histories({}))
        self.assertIsNone(row(out, 'ISA')['week_change_pct'])
        self.assertIsNone(out['total']['week_change_pct'])


class Month(unittest.TestCase):
    # October closes at 100 on Friday 30th; Monday 2 November closes at 110, Tuesday at 121.
    MONTH = [100, 100, 100, 110, 121]  # Friday 30 October to Tuesday 3 November

    def month(self, fetched_at, day_move, pts=None):
        h = histories({'Alex ISA': points('2026-10-30', self.MONTH) if pts is None else pts})
        return row(summarise(snapshot(fetched_at, {'Alex ISA': (day_move, 9.0)}), h), 'ISA')['month_change_pct']

    def test_the_month_runs_from_the_last_close_before_the_1st_with_the_live_day_move(self):
        self.assertAlmostEqual(self.month('2026-11-04T14:00:00+00:00', 1.0), 22.21, places=4)  # 1.21 * 1.01
        self.assertEqual(self.month('2026-11-02T14:00:00+00:00', 0.7), 0.7, 'its first trading day is the day')

    def test_a_weekend_in_a_new_month_still_shows_fridays_month(self):
        # Sunday 1 November holds Friday 30 October's close; September closed at 80 on the 30th.
        pts = points('2026-09-30', [80] * 29 + [100, 125])  # 29 October closes at 100
        self.assertAlmostEqual(self.month('2026-11-01T10:00:00+00:00', 10.0, pts), 37.5, places=4)

    def test_an_account_opened_this_month_counts_from_its_first_point(self):
        self.assertAlmostEqual(self.month('2026-11-05T14:00:00+00:00', 0.0, points('2026-11-03', [1.0, 1.02])), 2.0, places=4)

    def test_the_sipps_month_weights_each_by_its_value_at_the_start_of_the_month(self):
        h = histories({'Alex SIPP': points('2026-10-30', [100, 100, 100, 102], value=3000.0),
                       'Sam SIPP': points('2026-10-30', [100, 100, 100, 98], value=1000.0)})
        out = summarise(snapshot('2026-11-03T09:00:00+00:00', {'Alex SIPP': (0.0, 0), 'Sam SIPP': (0.0, 0)}), h)
        self.assertAlmostEqual(row(out, 'SIPP')['month_change_pct'], 1.0, places=4)


class Accounts(unittest.TestCase):
    def test_today_and_all_time_per_account_and_for_the_total(self):
        out = summarise(snapshot('2026-11-24T09:00:00+00:00', {'Alex ISA': (0.4, 12.5), 'Sam SIPP': (-0.3, 30.25)},
                                 total_day=0.1, total_gain=21.0), histories({}))
        self.assertEqual(row(out, 'ISA')['day_change_pct'], 0.4)
        self.assertEqual(row(out, 'ISA')['all_time_pct'], 12.5)
        self.assertEqual(row(out, 'SIPP')['day_change_pct'], -0.3)
        self.assertEqual(row(out, 'SIPP')['all_time_pct'], 30.25)
        self.assertEqual(out['total']['day_change_pct'], 0.1)
        self.assertEqual(out['total']['all_time_pct'], 21.0)

    def test_short_names_in_the_screens_order(self):
        names = ['Example Ltd trading account', 'Sam SIPP', 'Alex ISA', 'Alex SIPP']
        out = summarise(snapshot('2026-11-24T09:00:00+00:00', {n: (0, 0) for n in names}), histories({}))
        self.assertEqual([a['name'] for a in out['accounts']], ['ISA', 'SIPP', 'Company'])

    def test_an_unknown_account_keeps_its_own_name_shortened_after_the_known_ones(self):
        names = ['Spare Stocks and Shares ISA', 'Alex SIPP', 'Sam GIA']
        out = summarise(snapshot('2026-11-24T09:00:00+00:00', {n: (0, 0) for n in names}), histories({}))
        self.assertEqual([a['name'] for a in out['accounts']], ['SIPP', 'Sam GIA', 'Spare Stock…'])

    def test_the_accounts_carry_percentages_only_never_money(self):
        h = histories({n: points('2026-11-20', [100, 100, 100, 101], value=4321.0) for n in ACCOUNT_NAMES})
        out = summarise(snapshot('2026-11-24T09:00:00+00:00', {n: (0.1, 2.0) for n in ACCOUNT_NAMES}), h)
        text = repr(out)
        for word in ('value', 'cash', 'cost', 'gain_gbp', 'deposits', '_gbp', '4321', '12345', '9876', '2469', '1111'):
            self.assertNotIn(word, text)
        self.assertEqual(sorted(out['accounts'][0]), ['all_time_pct', 'day_change_pct', 'month_change_pct', 'name', 'week_change_pct'])
        self.assertEqual(sorted(out['total']), ['all_time_pct', 'day_change_pct', 'week_change_pct'])


# --- SIPP: Alex SIPP and Sam SIPP as one row -------------------------------------------------
# Made-up values: Alex's is worth 3060 now and Sam's 990.

def both_sipps(alex, sam):
    return {'Alex SIPP': alex + (3060.0,), 'Sam SIPP': sam + (990.0,)}


class Sipp(unittest.TestCase):
    def test_the_two_sipps_are_one_row(self):
        out = summarise(snapshot('2026-11-24T09:00:00+00:00', {'Alex ISA': (0, 0), **both_sipps((0, 0), (0, 0))}),
                        histories({}))
        self.assertEqual([a['name'] for a in out['accounts']], ['ISA', 'SIPP'])

    def test_today_weights_each_by_its_value_at_the_previous_close(self):
        # Alex's +2% on 3060 was 3000 at the close; Sam's -1% on 990 was 1000.
        out = summarise(snapshot('2026-11-24T09:00:00+00:00', both_sipps((2.0, 0), (-1.0, 0))), histories({}))
        self.assertAlmostEqual(row(out, 'SIPP')['day_change_pct'], 1.25, places=4)  # (3000 * 2 - 1000) / 4000

    def test_the_week_weights_each_by_its_value_at_the_start_of_the_week(self):
        h = histories({'Alex SIPP': points('2026-11-20', [100, 100, 100, 102], value=3000.0),  # +2%
                       'Sam SIPP': points('2026-11-20', [100, 100, 100, 98], value=1000.0)})  # -2%
        out = summarise(snapshot('2026-11-24T09:00:00+00:00', both_sipps((0.0, 0), (0.0, 0))), h)
        self.assertAlmostEqual(row(out, 'SIPP')['week_change_pct'], 1.0, places=4)  # (3000 * 2 - 1000 * 2) / 4000

    def test_a_sipp_without_a_week_leaves_the_others_alone(self):
        h = histories({'Alex SIPP': points('2026-11-20', [100, 100, 100, 102], value=3000.0)})
        out = summarise(snapshot('2026-11-24T09:00:00+00:00', both_sipps((0.0, 0), (5.0, 0))), h)
        self.assertAlmostEqual(row(out, 'SIPP')['week_change_pct'], 2.0, places=4)

    def test_all_time_is_the_combined_gain_against_the_combined_money_put_in(self):
        # Alex's 3060 at +2% had 3000 put in; Sam's 990 at +65% had 600.
        out = summarise(snapshot('2026-11-24T09:00:00+00:00', both_sipps((0, 2.0), (0, 65.0))), histories({}))
        self.assertAlmostEqual(row(out, 'SIPP')['all_time_pct'], 12.5, places=4)  # 4050 / 3600 - 1

    def test_a_figure_one_sipp_lacks_comes_from_the_other(self):
        out = summarise(snapshot('2026-11-24T09:00:00+00:00', both_sipps((None, None), (-1.0, 65.0))), histories({}))
        self.assertAlmostEqual(row(out, 'SIPP')['day_change_pct'], -1.0, places=4)
        self.assertAlmostEqual(row(out, 'SIPP')['all_time_pct'], 65.0, places=4)
        out = summarise(snapshot('2026-11-24T09:00:00+00:00', both_sipps((None, None), (None, None))), histories({}))
        self.assertEqual([row(out, 'SIPP')[k] for k in ('day_change_pct', 'week_change_pct', 'all_time_pct')],
                         [None, None, None])

    def test_one_sipp_alone_shows_its_own_figures(self):
        out = summarise(snapshot('2026-11-24T09:00:00+00:00', {'Sam SIPP': (-0.3, 30.25)}), histories({}))
        self.assertEqual(row(out, 'SIPP'), {'name': 'SIPP', 'day_change_pct': -0.3, 'week_change_pct': None, 'month_change_pct': None,
                                            'all_time_pct': 30.25})

    def test_the_combined_row_carries_percentages_only(self):
        h = histories({'Alex SIPP': points('2026-11-20', [100, 100, 100, 102], value=3000.0)})
        out = summarise(snapshot('2026-11-24T09:00:00+00:00', both_sipps((2.0, 2.0), (-1.0, 65.0))), h)
        self.assertEqual(sorted(row(out, 'SIPP')), ['all_time_pct', 'day_change_pct', 'month_change_pct', 'name', 'week_change_pct'])
        for word in ('3060', '990', '3000', '600', 'value', '_gbp'):
            self.assertNotIn(word, repr(out))


if __name__ == '__main__':
    unittest.main()
