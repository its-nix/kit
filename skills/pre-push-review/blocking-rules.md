## Blocking rules

### R-1 Changed behavior has a test
A change that adds or alters behavior adds or updates a test that fails without the change.
Violation: the diff changes production behavior and no test in the diff covers it.
Instead: add the failing test first, then the change.

### R-2 No speculative generality
Build what the change needs now. Do not add an interface, option, parameter, config key, hook or
abstraction layer for a need that no code in the diff has.
Violation: the diff itself shows a new parameter, option, interface or layer is unused or speculative, for
example a parameter its function never reads, or a description or comment saying it is for later. If a caller or
consumer could exist outside the diff, such as an existing generic loader, it is not a violation.
Instead: write the direct code, and abstract when a second real use appears.

### R-3 No dead code
The diff leaves no code that cannot run or is never used.
Violation: commented-out code, or code the diff itself shows can never run, such as statements after an
unconditional return or throw, or a branch whose condition is a constant false. Never treat code as dead only
because no caller appears in the diff: callers, overrides, exports, dynamic dispatch and framework hooks may
be outside the shown lines.
Instead: delete it. Version control keeps history.

### R-4 No visible duplication
Reuse code the change already shows instead of copying it.
Violation: the diff pastes a block that is already present in the diff or in the unchanged context it
shows, with at most names changed.
Instead: call or extract the existing code.
