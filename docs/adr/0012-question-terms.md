# 0012 · Keep question words from displacing the evidence

The first `ata -p` run for “When is the launch review?” returned a decision about delaying a launch. The desired sentence specified a Friday review in another note. See the [three-note fixture](../../tests/vault.test.ts).

A MiniSearch diagnostic showed `when` and `launch` matched the decision at 6.48 points. `launch` and `review` matched the schedule at 5.83. Reducing the path boost from 0.65 to 0.35 still put the wrong passage first at 5.86. Dropping it to 0.1 flipped the order but would weaken useful filename matches in every search. Omitting just the question word gave the schedule 5.83 and the decision 1.61. On another question, `we` matched both the pronoun and the prefix of `weeks`.

The existing query filter already handles words such as `why`, `where` and `the`. For local questions, also omit `when` and `we` when other terms survive. Preserve a literal search for these words on their own. Keep the stricter topic filter for public research unchanged. Keep the query shown to the user, the citation text, all field weights and original data intact. No reranker, extra data or model needed.

This is a small regression fixture. A word can be meaningful in a title, and matching lexical terms still cannot infer every intent. New examples should test that boundary before expanding the list.
