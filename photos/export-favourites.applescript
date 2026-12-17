-- Export N photos (not videos) from the Photos Favourites album into a folder: first up to
-- 10 taken on this calendar date (give or take 3 days) in past years, then random
-- favourites to make up N.
-- Usage: osascript export-favourites.applescript <count> <folder>
-- Each is exported as Photos shows it, edits such as a rotation included (an original would
-- lose them). Needs only permission to control Photos; Photos downloads any photo kept in iCloud.
-- Prints what it picked, and how many it could not export with the first reason Photos gave.
property onThisDayMax : 10
property windowDays : 3

on run argv
	set wanted to (item 1 of argv) as integer
	set dest to POSIX file (item 2 of argv)
	tell application "Photos"
		set favs to media items of favorites album
		set pool to {}
		set taken to {}
		repeat with m in favs
			set f to filename of m
			if f does not end with ".mov" and f does not end with ".MOV" and f does not end with ".mp4" and f does not end with ".MP4" then
				set end of pool to contents of m
				set end of taken to date of m
			end if
		end repeat
	end tell
	set picks to my pickOrder(taken, current date, wanted)
	set failed to 0
	set firstError to ""
	tell application "Photos"
		repeat with i in item 1 of picks
			try
				export {item (contents of i) of pool} to dest
			on error msg number n
				set failed to failed + 1
				if firstError is "" then set firstError to msg & " (" & (n as text) & ")"
			end try
		end repeat
	end tell
	set report to ((count of item 1 of picks) as text) & " of " & ((count of pool) as text) & " favourites, " & ((item 2 of picks) as text) & " from this day"
	if failed > 0 then set report to report & ", " & (failed as text) & " not exported: " & firstError
	return report
end run

-- Which photos to send, as {indices into takenDates, how many of them are from this day}: up to
-- onThisDayMax taken within windowDays of today's date in an earlier year, in random order,
-- then random others until there are `wanted`. A date with no value counts as another day.
on pickOrder(takenDates, today, wanted)
	set onDay to {}
	set others to {}
	repeat with i from 1 to count of takenDates
		set d to item i of takenDates
		if my isOnThisDay(d, today) then
			set end of onDay to i
		else
			set end of others to i
		end if
	end repeat
	set limit to onThisDayMax
	if wanted < limit then set limit to wanted
	set firstPicks to my sample(onDay, limit)
	set leftover to {}
	repeat with i in onDay
		if firstPicks does not contain (contents of i) then set end of leftover to contents of i
	end repeat
	set extra to my sample(others & leftover, wanted - (count of firstPicks))
	return {firstPicks & extra, count of firstPicks}
end pickOrder

on isOnThisDay(d, today)
	if class of d is not date then return false
	if year of d is greater than or equal to year of today then return false
	set midnight to my dayStart(today)
	repeat with y in {(year of today) - 1, year of today, (year of today) + 1}
		copy my dayStart(d) to moved
		set day of moved to 1
		set year of moved to (contents of y)
		set month of moved to month of d
		set day of moved to day of d
		set gap to (moved - midnight) / days
		if gap < 0 then set gap to -gap
		if gap is less than or equal to windowDays then return true
	end repeat
	return false
end isOnThisDay

on dayStart(d)
	copy d to s
	set time of s to 0
	return s
end dayStart

-- Up to n items of xs, in random order, each at most once.
on sample(xs, n)
	set pool to xs
	set picked to {}
	repeat while (count of picked) < n and (count of pool) > 0
		set i to random number from 1 to (count of pool)
		set end of picked to item i of pool
		if (count of pool) is 1 then
			set pool to {}
		else if i is 1 then
			set pool to items 2 thru -1 of pool
		else if i is (count of pool) then
			set pool to items 1 thru -2 of pool
		else
			set pool to (items 1 thru (i - 1) of pool) & (items (i + 1) thru -1 of pool)
		end if
	end repeat
	return picked
end sample
