# Nix engineering rules

Implementers and independent reviewers use the same engineering rules. Include relevant project rules in the requirements supplied to the upstream Superpowers review.

- **Blocking rules (`R-n`)** are objective. A violation fails review, and the reviewer must cite the rule
  ID and the changed lines.
- **Advisory rules (`A-n`)** are principles that need judgment. The reviewer may mention them only as
  non-blocking comments. They never fail a PR.

Linters, formatters and type checks stay the authority on style. These rules do not repeat them.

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

## Advisory rules

### A-1 Single Responsibility
A module or function has one reason to change.
Violation: one unit mixes unrelated concerns, such as parsing, storage and presentation.
Instead: split it by responsibility.

### A-2 Open/Closed
Extend behavior without editing stable code where a real second case exists.
Violation: each new case adds another branch to the same long conditional.
Instead: use a table, strategy or small function per case, once the second case is real.

### A-3 Liskov Substitution
A subtype works wherever its parent works.
Violation: an override throws, ignores or narrows what the parent promised.
Instead: change the hierarchy or compose instead of inheriting.

### A-4 Interface Segregation
Callers depend only on what they use.
Violation: a caller must accept a wide interface to use one method.
Instead: pass the narrow function or a small interface.

### A-5 Dependency Inversion
High-level policy does not depend on low-level detail.
Violation: business logic constructs its own database, network or clock client.
Instead: pass the dependency in, so tests can substitute it.

### A-6 KISS
Choose the simplest design that meets the requirement.
Violation: a clever or indirect construct where a plain one would do.
Instead: write the plain version.

### A-7 Clean names and small functions
Names say what a thing is for. A function does one thing at one level of detail.
Violation: vague names such as `data` or `handle`, or a function long enough to need section comments.
Instead: rename, or extract the commented sections into named functions.

### A-8 Cohesion and coupling
Things that change together live together. Modules reach into each other as little as possible.
Violation: a change that edits many distant modules for one idea, or one that reaches into another
module's internals.
Instead: move the related code together and use the module's public interface.

### A-9 State assumptions and ask
Say what you assume before you build on it. When the request is unclear, ask instead of choosing silently.
Violation: the change rests on a guess about intent that appears nowhere in the request, the code or the description.
Instead: write the assumption down, or ask the one question that settles it.

### A-10 Touch only what the request needs
Every changed line traces to the request. Clean up what your own change made unused, and nothing else.
Violation: a diff that reformats, renames or rewrites code unrelated to the request.
Instead: leave unrelated code alone, and mention what you noticed.

### A-11 Turn the task into checks
Turn the request into checks that can pass or fail, then repeat the change and the checks until they pass.
Violation: work reported as done with no check that shows the request is met.
Instead: name the check first, run it, and fix until it passes.
