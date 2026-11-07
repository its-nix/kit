# GLOSSARY.md Format

## Structure

```md
# {Context Name}

{One or two sentence description of what this context is and why it exists.}

## Language

**Order**:
{A one or two sentence description of the term}
_Avoid_: Purchase, transaction
```

## Rules

- Pick one canonical word and list synonyms under `_Avoid_`.
- Keep definitions to one or two sentences: what the concept is, not implementation behavior.
- Include only domain-specific terms, not general programming concepts.
- Group terms only when natural clusters emerge.

For multi-context repositories, keep a root `GLOSSARY-MAP.md` listing each context, its glossary location, and cross-context relationships. If neither map nor glossary exists, create a root `GLOSSARY.md` lazily when the first term is resolved.
