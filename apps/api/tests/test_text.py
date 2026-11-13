from app.text import (
    content_tokens,
    name_keys,
    ngrams,
    normalize,
    normalize_tag,
    normalize_type,
    tag_key,
)


def test_normalize_ignores_case_accents_and_punctuation():
    assert normalize("Selin Y.") == "selin y"
    assert normalize("  SELIN  ") == "selin"
    assert normalize("Işık Yıldız") == "isik yildiz"
    assert normalize("İstanbul") == "istanbul"
    assert normalize("Zoë O'Brien-Smith") == "zoe o brien smith"


def test_name_keys_cover_name_and_aliases():
    assert name_keys("Selin Yılmaz", ["Selin", "Sel"]) == ["sel", "selin", "selin yilmaz"]


def test_ngrams_find_multi_word_names_inside_an_entry():
    grams = ngrams("Met Selin Yilmaz at Stripe yesterday")
    assert "selin yilmaz" in grams
    assert "stripe" in grams
    assert "at" not in grams  # stopwords alone are not evidence


def test_content_tokens_drop_stopwords_and_possessive_s():
    assert content_tokens("Selin's idea for the app") == ["selin", "idea", "app"]


def test_normalize_tag():
    assert normalize_tag("#Friends") == "friends"
    assert normalize_tag("Ideas / Start Up") == "ideas/start-up"
    assert normalize_tag("  # ") == ""


def test_tag_key_collapses_near_duplicates():
    assert tag_key("startup") == tag_key("startups") == tag_key("start-up")
    assert tag_key("ideas/startup") == tag_key("ideas/startups")
    assert tag_key("news") != tag_key("new")
    assert tag_key("fintech") != tag_key("friends")


def test_types_are_free_but_tidy():
    assert normalize_type("Person") == normalize_type("people") == "person"
    assert normalize_type("Companies") == normalize_type("organisation") == "company"
    assert normalize_type("date") == "day" and normalize_type("Product") == "item"
    # Anything someone said is a talk.
    assert normalize_type("Quote") == normalize_type("Sentence") == normalize_type("call") == "talk"
    assert normalize_type("Statements") == normalize_type("conversation") == "talk"
    assert normalize_type("Opinions") == normalize_type("belief") == "opinion"
    assert normalize_type("Screenshot") == "photo" and normalize_type("document") == "pdf"
    assert normalize_type("Board Games") == "board-game"  # anything else is kept, singular
    assert normalize_type("") == normalize_type("  ") == "other"


def test_people_companies_and_ideas_are_the_main_objects():
    from app.text import is_main

    assert all(is_main(t) for t in ("person", "company", "idea"))
    assert not any(is_main(t) for t in ("event", "talk", "photo", "pdf", "place", "day", "opinion"))
