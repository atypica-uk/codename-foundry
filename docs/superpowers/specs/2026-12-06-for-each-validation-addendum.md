# ForEach Validation Addendum

**Date:** 2026-12-06
**Status:** Accepted
**Extends:** [ForEach and Project Workflow design](2026-12-06-for-each-project-workflow-design.md)

---

The design said body artifacts must be “unique within the body” and must not
shadow outer artifacts. That literal rule would reject the canonical per-task
review loop: an Engineer produces `code`, then a Review → Verify → Fix loop
re-produces `code` with the repair.

The implemented rule is:

- A body artifact may **not** shadow an artifact that existed before the
  `forEach` node, or the node’s own `produces.name`.
- Each body list has its own duplicate scope. A nested loop may re-produce an
  item-local artifact (latest-wins), but two steps in the same list may not
  produce the same name.
- A step after a nested loop in the same `forEach` body may not re-produce a
  name already produced in that body scope; the loop’s names join the body
  scope after the loop.

This preserves the no-outer-shadowing guarantee while allowing the F10
Engineer → Review → Verify → Fix shape.
