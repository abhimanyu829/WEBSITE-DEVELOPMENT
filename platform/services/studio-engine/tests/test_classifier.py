from studio_engine.modes.classifier import ModeClassifier, classify_intent

CASES = [
    # 10 greetings -> chat
    ("Hi", "chat"), ("Hello", "chat"), ("Hey there", "chat"), ("Good morning", "chat"), ("Thanks!", "chat"),
    ("ok", "chat"), ("cool", "chat"), ("How are you?", "chat"), ("gm", "chat"), ("nice", "chat"),
    # 10 explanations -> explain
    ("Explain how the header works", "explain"), ("Why did you use that approach?", "explain"),
    ("How does the preview verification work?", "explain"), ("What is the purpose of site.json?", "explain"),
    ("Tell me about this project architecture", "explain"), ("Describe the layout component", "explain"),
    ("Walk me through the build pipeline", "explain"), ("What does the routing config do?", "explain"),
    ("Why is the page using CSS variables?", "explain"), ("How did you split the components?", "explain"),
    # 10 build requests -> build
    ("Make the header black", "build"), ("Add a pricing section", "build"), ("Change the headline to Built for what's next.", "build"),
    ("Rename forma to abhibhi", "build"), ("Create a contact form", "build"), ("Update the footer color to blue", "build"),
    ("Build a dashboard page", "build"), ("Replace the hero text with Welcome", "build"), ("Remove the pricing card", "build"),
    ("Implement a login page", "build"),
    # 10 debug requests -> debug
    ("Fix the broken header button", "debug"), ("The menu button is not working", "debug"),
    ("The page crashes when I click submit", "debug"), ("Debug the failing build", "debug"),
    ("There is an error in the console", "debug"), ("The form is broken", "debug"),
    ("Fix the bug in the navigation", "debug"), ("Something is failing in tests", "debug"),
    ("The login button doesn't work", "debug"), ("Debug why the header click fails", "debug"),
    # 10 edge/other safe cases -> chat/test/review/terminal/explain/ambiguous chat
    ("Run the tests", "test"), ("Run tests", "test"), ("Review my code for issues", "review"),
    ("Audit the project for security problems", "review"), ("Run npm install", "terminal"),
    ("Show git status", "terminal"), ("Run tests with vitest", "test"), ("Could you explain why the header changed?", "explain"),
    ("hmm", "chat"), ("something random", "chat"),
]


def test_mode_classifier_50_cases_accuracy():
    classifier = ModeClassifier()
    correct = 0
    for message, expected in CASES:
        result = classifier.classify(message)
        if result.mode == expected:
            correct += 1
    accuracy = correct / len(CASES)
    assert len(CASES) == 50
    assert accuracy >= 0.9, f"accuracy={accuracy:.2f}"

    clear = [classify_intent(message) for message, expected in CASES if expected != "chat"]
    assert all(item["confidence"] >= 0.7 for item in clear)


def test_mode_locking_and_context_boost():
    classifier = ModeClassifier()
    locked = classifier.classify("Hi", locked_mode="build")
    assert locked.mode == "build" and locked.confidence == 1.0
    follow = classifier.classify("now add a footer", history=[{"mode": "build"}])
    assert follow.mode == "build"
    why = classifier.classify("why?", history=[{"mode": "build"}])
    assert why.mode == "explain"
    ambiguous = classify_intent("hmm")
    assert ambiguous["mode"] == "chat" and ambiguous["clarification_needed"] is True


def test_chat_mode_is_read_only_allowlist_empty():
    from studio_engine.modes.transitions import allowed_tools_for_mode, is_read_only_mode
    assert is_read_only_mode("chat") and is_read_only_mode("explain") and is_read_only_mode("review")
    assert allowed_tools_for_mode("chat") == set()
    assert "write_patch" not in allowed_tools_for_mode("explain")
    assert "write_patch" in allowed_tools_for_mode("build")
