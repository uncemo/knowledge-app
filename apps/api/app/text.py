"""Text normalisation used for matching names and keeping tags clean."""

import re
import unicodedata

_PUNCT = re.compile(r"[^\w\s]|_")
_DOTLESS = {ord("ı"): "i", ord("İ"): "i"}

# Words too common to be evidence that an entry mentions a thing.
STOPWORDS = frozenset(
    """
    a an and are as at be but by for from has have he her his i in is it its me my not of on or
    our she so that the their they this to was we were with you your
    bir bu da de ve ile icin ben sen o biz siz ama
    """.split()
)


def normalize(text: str) -> str:
    """Lowercase, strip accents and punctuation, collapse whitespace.

    "Selin Y." -> "selin y", "IŞIK Yıldız" -> "isik yildiz".
    """
    text = text.translate(_DOTLESS).casefold()
    text = unicodedata.normalize("NFKD", text)
    text = "".join(c for c in text if not unicodedata.combining(c))
    text = _PUNCT.sub(" ", text)
    return " ".join(text.split())


def name_keys(name: str, aliases: list[str] | None = None) -> list[str]:
    """Normalised forms of a thing's name and aliases."""
    keys = {normalize(n) for n in [name, *(aliases or [])]}
    keys.discard("")
    return sorted(keys)


def content_tokens(text: str) -> list[str]:
    """Distinct meaningful words of a text, normalised."""
    seen: dict[str, None] = {}
    for tok in normalize(text).split():
        if len(tok) >= 2 and tok not in STOPWORDS:
            seen.setdefault(tok)
    return list(seen)


def ngrams(text: str, max_n: int = 4) -> list[str]:
    """All runs of 1..max_n consecutive words, normalised. Used to spot names inside an entry."""
    words = normalize(text).split()
    out: dict[str, None] = {}
    for n in range(1, max_n + 1):
        for i in range(len(words) - n + 1):
            gram = " ".join(words[i : i + n])
            if n == 1 and (len(gram) < 2 or gram in STOPWORDS):
                continue
            out.setdefault(gram)
    return list(out)


def normalize_tag(raw: str) -> str:
    """"#Ideas / Start Up" -> "ideas/start-up". Empty string if nothing usable."""
    segments = []
    for seg in raw.strip().lstrip("#").split("/"):
        seg = normalize(seg).replace(" ", "-")
        if seg:
            segments.append(seg)
    return "/".join(segments)


def _singular(word: str) -> str:
    if len(word) > 4 and word.endswith("ies"):
        return word[:-3] + "y"
    if len(word) > 4 and word.endswith("s") and not word.endswith("ss"):
        return word[:-1]
    return word


def tag_key(name: str) -> str:
    """Collapses near duplicates: startup, startups and start-up share one key."""
    return "/".join(_singular(seg.replace("-", "")) for seg in name.split("/"))


# The usual kinds of object. Others are allowed; these are what near-synonyms collapse onto.
CORE_TYPES = (
    "person", "company", "event", "place", "idea", "topic", "item", "day", "quote", "opinion", "other",
)  # fmt: skip

_TYPE_ALIASES = {
    "people": "person", "human": "person", "friend": "person", "contact": "person",
    "organisation": "company", "organization": "company", "business": "company",
    "startup": "company", "employer": "company", "brand": "company",
    "location": "place", "city": "place", "country": "place", "address": "place", "venue": "place",
    "date": "day", "meeting": "event", "trip": "event", "party": "event",
    "product": "item", "object": "item", "thing": "other", "possession": "item", "gadget": "item",
    "sentence": "quote", "saying": "quote", "phrase": "quote", "quotation": "quote",
    "statement": "quote", "remark": "quote", "comment": "quote", "said": "quote",
    "belief": "opinion", "view": "opinion", "thought": "opinion", "judgement": "opinion",
    "judgment": "opinion", "take": "opinion",
    "concept": "topic", "subject": "topic", "plan": "idea",
}  # fmt: skip


def normalize_type(raw: str) -> str:
    """A clean, singular type name. "People" -> "person", "Board Games" -> "board-game"."""
    name = normalize(raw or "").replace(" ", "-")
    if not name:
        return "other"
    name = _singular(name)
    return _TYPE_ALIASES.get(name, name)[:40]


# Kinds of object that belong to one person, and the line that person has to them.
OWNED_TYPES = {"quote": "said", "opinion": "thinks"}

# An opinion is also joined to each thing it is about, with this relation.
ABOUT = "about"
# Kinds of object an opinion is never joined to.
NOT_ABOUT = ("quote", "opinion", "day")
