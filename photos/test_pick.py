"""Tests for the photo picker in export-favourites.applescript, run without Photos.

The script is compiled and loaded by a small AppleScript that calls its pickOrder handler
with made-up dates, so nothing here asks Photos for anything. Needs macOS (osascript).
"""
import os
import subprocess
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))

HARNESS = '''
on mk(y, m, d)
	set t to current date
	set day of t to 1
	set year of t to y
	set month of t to m
	set day of t to d
	set time of t to 43200
	return t
end mk

on run argv
	set s to load script POSIX file (item 1 of argv)
	set today to mk({today})
	set ds to {{{dates}}}
	set r to s's pickOrder(ds, today, {wanted})
	set AppleScript's text item delimiters to ","
	return ((item 1 of r) as text) & ";" & ((item 2 of r) as text)
end run
'''


def pick(today, dates, wanted):
    """Indices (1-based) the picker chose, and how many it counted as on this day."""
    with tempfile.TemporaryDirectory() as folder:
        compiled = os.path.join(folder, 'export.scpt')
        subprocess.run(['osacompile', '-o', compiled, os.path.join(HERE, 'export-favourites.applescript')],
                       check=True, capture_output=True)
        harness = HARNESS.format(today='%d, %d, %d' % today, wanted=wanted,
                                 dates=', '.join('mk(%d, %d, %d)' % d if d else 'missing value' for d in dates))
        script = os.path.join(folder, 'harness.applescript')
        with open(script, 'w') as f:
            f.write(harness)
        out = subprocess.run(['osascript', script, compiled], check=True, capture_output=True,
                             text=True).stdout.strip()
    chosen, on_day = out.split(';')
    return [int(i) for i in chosen.split(',') if i], int(on_day)


class Pick(unittest.TestCase):
    def test_up_to_ten_from_this_day_in_past_years_first_then_others_to_make_up_twenty(self):
        on_this_day = [(2015 + i % 10, 11, 25 + i % 7) for i in range(12)]   # 25 Nov to 1 Dec
        others = [(2020, 6, 1 + i) for i in range(18)]
        chosen, on_day = pick((2026, 11, 28), on_this_day + others, 20)
        self.assertEqual(on_day, 10)
        self.assertEqual(len(chosen), 20)
        self.assertEqual(len(set(chosen)), 20)
        self.assertTrue(all(i <= 12 for i in chosen[:10]))

    def test_four_days_away_is_not_this_day(self):
        chosen, on_day = pick((2026, 11, 28), [(2020, 11, 24), (2020, 12, 2), (2020, 11, 25)], 20)
        self.assertEqual(on_day, 1)
        self.assertEqual(chosen[0], 3)
        self.assertEqual(sorted(chosen), [1, 2, 3])

    def test_the_window_crosses_new_year(self):
        chosen, on_day = pick((2026, 12, 30), [(2020, 6, 1), (2019, 1, 2)], 1)
        self.assertEqual((chosen, on_day), ([2], 1))
        chosen, on_day = pick((2027, 1, 1), [(2020, 6, 1), (2021, 12, 30)], 1)
        self.assertEqual((chosen, on_day), ([2], 1))

    def test_this_year_and_undated_photos_are_not_this_day(self):
        chosen, on_day = pick((2026, 11, 28), [(2026, 11, 27), None, (2020, 1, 1)], 20)
        self.assertEqual(on_day, 0)
        self.assertEqual(sorted(chosen), [1, 2, 3])

    def test_fewer_favourites_than_wanted_sends_them_all(self):
        chosen, _ = pick((2026, 11, 28), [(2020, 1, 1), (2021, 2, 2)], 20)
        self.assertEqual(sorted(chosen), [1, 2])


if __name__ == '__main__':
    unittest.main()
