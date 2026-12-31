from __future__ import annotations

from studio_engine.agent.graph import _expected_for_llm_plan


def test_replace_pairs_put_new_in_texts_and_old_in_forbidden():
    prompt = (
        "Update the three problem cards with timestamps using the following exact text replacements:\n\n"
        "Card 1:\n"
        'Replace "Tuesday, 10:00" with "Monday, 09:15"\n'
        'Replace "1:1s that turn into status updates" with "Meetings that end without decisions"\n'
        'Replace "Thirty minutes a week, and you still don’t know how they’re really doing." '
        'with "An hour with the whole team, and nobody is sure who owns the next step."\n'
    )
    expected = _expected_for_llm_plan(prompt)
    assert "Monday, 09:15" in expected["texts"]
    assert "Meetings that end without decisions" in expected["texts"]
    assert "An hour with the whole team, and nobody is sure who owns the next step." in expected["texts"]

    for old in (
        "Tuesday, 10:00",
        "1:1s that turn into status updates",
        "Thirty minutes a week, and you still don’t know how they’re really doing.",
    ):
        assert old not in expected["texts"]
        assert old in expected["forbidden_texts"]


def test_standalone_quoted_heading_still_verified():
    expected = _expected_for_llm_plan('Add a heading "Build faster" to "about.html"')
    assert expected["texts"] == ["Build faster"]
    assert "forbidden_texts" not in expected


def test_change_rename_curly_quotes():
    expected = _expected_for_llm_plan('Change “Lead Well” to “AbhibhiDeveloper”')
    assert expected["texts"] == ["AbhibhiDeveloper"]
    assert expected["forbidden_texts"] == ["Lead Well"]

