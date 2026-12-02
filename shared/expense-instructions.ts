/** Instructions pasted into Claude in Chrome for entering approved expenses into NetSuite Employee Center. */
export function expenseInstructions(siteUrl: string): string {
  return `Enter Midsouth Hauling's approved expenses into NetSuite Employee Center, one job at a time.

THE MOST IMPORTANT RULE: NEVER CREATE A NEW TASK IN NETSUITE.
Every expense goes on the customer's EXISTING task. The ONE thing you may create is an expense report from that matched
task's own "Create Expense Report" button: that is the correct, approved way to put an expense on the task, so use it
without asking. Never use any other "New" or "Create" button (no new tasks, customers, sales orders or anything else). Only expense a job when you have found its existing NetSuite task
AND that task matches BOTH:
  - the customer's NAME, and
  - the building's SERIAL NUMBER (the Building Inventory Number, e.g. ULBC-205405-1024-071923; ignore a suffix like -RAR).
If you can't find an existing task that matches both, or more than one task could match, DO NOT expense it, do not create
anything, and do not guess. Skip that job and tell me about it at the end.

1. Open ${siteUrl}/completed. Rows whose "In NetSuite" box says "Not yet" still need entering. Skip rows that say "Entered".
2. For one "Not yet" row, note the customer name and serial number, then click its "Photos" link. The photos page lists the
   expense line(s) for that job (memo and amount) and shows every job photo full size, labeled "photo 1 of 4" and so on.
   A repo can have two lines (the haul and a separate "Fuel" line): enter each as its own expense line.
3. In NetSuite, SEARCH for the customer's existing task. Open it and check that the customer name AND the serial number on
   the task match this job. If they don't both match, stop here for this job (see the rule above) and go to the next row.
4. TAKE A SCREENSHOT OF EACH PHOTO on the photos page, one screenshot per photo: scroll so the whole photo is on screen, then
   screenshot it. Do this every time, without being asked. These screenshots are what you attach to the expense.
5. On that matched, existing task, click its "Create Expense Report" button (this is allowed and expected; it makes an
   expense report linked to that task). On that report, add the expense line(s) exactly as shown (same memo, same amount),
   attach the photo screenshots from step 4, and submit it. Do not use any other "New" or "Create" button.
6. Once NetSuite confirms the expense was submitted, MARK THAT SAME TASK AS COMPLETE in NetSuite: on the matched task, set
   its status to "Complete" (or "Completed") and save. Only change the status of that one matched task, nothing else.
7. Then, EVERY TIME, go back to that job's photos page and click "Mark entered in NetSuite" (or tick the job's
   "In NetSuite" box on the Completed page). Do this right away, before starting the next job, so nothing gets entered twice.
   Order matters: expense submitted → task marked Complete → "In NetSuite" box checked.
8. If NetSuite shows an error, or you aren't sure the expense went through or the task saved as Complete, do NOT check the
   "In NetSuite" box. Stop and tell me which job and which step failed.
9. Repeat for the next "Not yet" row. When none are left, tell me how many you entered and marked Complete, the total, and
   list every job you skipped because you couldn't find a task matching both the name and the serial number.

Never create a task (the task's own "Create Expense Report" button is the only create button you use), never change amounts, never mark Complete a task you didn't just expense, never check the box for a job
you didn't submit, and never untick a box that already says "Entered".`;
}
