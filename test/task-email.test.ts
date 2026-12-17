import { describe, expect, it } from "vitest";
import { jobTypeForTask, parseTaskEmail } from "../worker/task-email";

const SAMPLE = `The following task has been assigned to you by Ronnie Moyers in Premier Portable Buildings.

Information regarding the task has been posted below.
To view the task record, log in to NetSuite then navigate to:
https://3464550.app.netsuite.com/app/crm/calendar/task.nl?id=660080

Task: REPO--INVOLUNTARY
Priority: Medium
Status: In Progress
Start Date: 12/17/2026
Due Date: 12/17/2026
Opportunity: Sales Order #SO178908
Comments: null
Associated companies, contacts:

21809:79442 FULLER, TYRIQ

PREMIER PORTABLE BUILDINGS 317 EAST STATE LINE RD SOUTH FULTON, TN 844-879-1468`;

describe("NetSuite task email", () => {
  it("reads the repo task", () => {
    expect(parseTaskEmail(SAMPLE)).toEqual({
      taskId: "660080", task: "REPO--INVOLUNTARY", status: "In Progress", salesOrder: "#SO178908",
      assignedBy: "Ronnie Moyers", customerName: "Tyriq Fuller", jobType: "repo",
    });
  });
  it("ignores other emails", () => {
    expect(parseTaskEmail("Hey, lunch tomorrow?")).toBeNull();
  });
  it("maps task names to job types", () => {
    expect(jobTypeForTask("DELIVERY--NEW")).toBe("new");
    expect(jobTypeForTask("REPO--ATTEMPTED")).toBe("attempted_repo");
    expect(jobTypeForTask("WARRANTY REPAIR")).toBeNull();
    expect(jobTypeForTask("INV HAUL")).toBeNull();
  });
});
