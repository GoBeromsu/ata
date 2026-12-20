# 0008 · Avoid repeated title boosts and respect the initial command order

Accepted before the 0.1.1 patch. Both issues surfaced in the public package.

## Original passages

The `idea` template places a personal reflection just below the note's H1. The same title is present in YAML and on every indexed passage. With `인출 연습` as the title and search query, [MiniSearch](https://lucaong.github.io/minisearch/) gave the reflection under the matching heading 8.008 in a two-passage probe, above 6.748 for the paragraph containing the actual search terms. Its title, heading and path signals counted the repeated title twice in the first two fields.

MiniSearch already supports choosing the value of each indexed field. Omitting a duplicate heading only while indexing scored the reflection 3.008 and the original 6.748. Asking about participants in the reflection still picked that paragraph. Keep the original section name in the returned evidence. No separate reranker or embedding service. The policy covers duplicate headings, without assuming an original must always be preferred over a personal interpretation.

## First five commands

The pinned Senpi autocomplete provider returned `interview` first and `search` ninth for a plain slash. `/mo` and `/as` correctly returned `model` and `aside` first. Its public provider accepts the catalog and returns sortable suggestions. Use the declared reading order when the prefix is exactly `/`. Keep the library's filtering, keyboard behavior, argument handling and fuzzy ordering once the user enters any letters.
