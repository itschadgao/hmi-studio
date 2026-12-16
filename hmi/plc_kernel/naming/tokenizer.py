"""Tokenizer for IO point descriptions using Forward Maximum Matching (FMM)."""

from __future__ import annotations

import re
from typing import Optional

from ..model import PointToken
from ..rules.parser import DictTerm

# Separators: spaces, commas, brackets, slashes, colons, semicolons
_SEPARATORS_RE = re.compile(r"^[\s,，()（）\[\]【】/、:：;；_]+", re.UNICODE)

# Numbering patterns: e.g. 1#, 2号, #1, or standalone digits
_NUMBER_TAG_RE = re.compile(r"^(\d+)[#号]", re.UNICODE)
_NUMBER_HASH_PREFIX_RE = re.compile(r"^#(\d+)", re.UNICODE)
_STANDALONE_DIGIT_RE = re.compile(r"^(\d+)(?=[^\w]|$|[\u4e00-\u9fa5])", re.UNICODE)

# Latin identifiers: e.g. P101, M-101, FC-01
_LATIN_RE = re.compile(r"^[A-Za-z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)*")


def tokenize(
    text: str,
    dictionary: dict[str, DictTerm],
) -> list[PointToken]:
    """
    Tokenize point description into term, number, latin, and unknown tokens.
    Follows KERNEL-SPEC Section 8 using Forward Maximum Matching.
    """
    if not text:
        return []

    tokens: list[PointToken] = []
    # Sort dictionary words by length descending for longest match
    dict_words_desc = sorted(dictionary.keys(), key=len, reverse=True)

    i = 0
    n = len(text)

    while i < n:
        # 1. Skip separators
        rest = text[i:]
        sep_m = _SEPARATORS_RE.match(rest)
        if sep_m:
            i += sep_m.end()
            continue

        if i >= n:
            break

        rest = text[i:]

        # 2. Check Number with tag (e.g. 1#, 2号, #1)
        num_m = _NUMBER_TAG_RE.match(rest)
        if num_m:
            num_str = num_m.group(1)
            raw_text = num_m.group(0)
            tokens.append(PointToken(text=raw_text, kind="number", en=num_str))
            i += len(raw_text)
            continue

        num_hash_m = _NUMBER_HASH_PREFIX_RE.match(rest)
        if num_hash_m:
            num_str = num_hash_m.group(1)
            raw_text = num_hash_m.group(0)
            tokens.append(PointToken(text=raw_text, kind="number", en=num_str))
            i += len(raw_text)
            continue

        # 3. Check Latin identifier (e.g. P101, M-101)
        latin_m = _LATIN_RE.match(rest)
        if latin_m:
            raw_latin = latin_m.group(0)
            clean_latin = raw_latin.replace("-", "")
            tokens.append(PointToken(text=raw_latin, kind="latin", en=clean_latin))
            i += len(raw_latin)
            continue

        # 4. Check standalone digit (e.g. "1 泵" or "泵1")
        digit_m = _STANDALONE_DIGIT_RE.match(rest)
        if digit_m:
            num_str = digit_m.group(1)
            tokens.append(PointToken(text=num_str, kind="number", en=num_str))
            i += len(num_str)
            continue

        # 5. Check dictionary terms (Forward Maximum Matching)
        matched_term: Optional[tuple[str, DictTerm]] = None
        for word in dict_words_desc:
            if rest.startswith(word):
                matched_term = (word, dictionary[word])
                break

        if matched_term:
            word, dt = matched_term
            tokens.append(PointToken(text=word, kind="term", en=dt.abbr))
            i += len(word)
            continue

        # 6. Unknown token (scan until separator, term, number, or latin starts)
        unk_start = i
        while i < n:
            curr_rest = text[i:]
            if _SEPARATORS_RE.match(curr_rest):
                break
            if _NUMBER_TAG_RE.match(curr_rest) or _NUMBER_HASH_PREFIX_RE.match(curr_rest) or _STANDALONE_DIGIT_RE.match(curr_rest):
                break
            if _LATIN_RE.match(curr_rest):
                break
            if any(curr_rest.startswith(w) for w in dict_words_desc):
                break
            i += 1

        unk_text = text[unk_start:i]
        if unk_text:
            tokens.append(PointToken(text=unk_text, kind="unknown", en=""))

    return tokens
