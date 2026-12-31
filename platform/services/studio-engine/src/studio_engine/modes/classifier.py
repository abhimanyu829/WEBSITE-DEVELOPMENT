from __future__ import annotations

import re
from dataclasses import dataclass, field

from studio_engine.observability.metrics import MODE_CLASSIFICATIONS, confidence_bucket

GREETING_PHRASES = frozenset({
    "hi", "hello", "hey", "yo", "sup", "hiya", "howdy", "good morning", "good afternoon", "good evening", "good night",
    "gm", "gn", "hola", "namaste", "thanks", "thank you", "thx", "ok", "okay", "cool", "nice", "great", "awesome",
    "hi there", "hello there", "hey there", "morning", "evening", "what's up", "whats up", "how are you",
})

EXPLICIT_MARKERS = {
    "chat:": "chat", "explain:": "explain", "review:": "review", "audit:": "review", "build:": "build",
    "test:": "test", "debug:": "debug", "terminal:": "terminal", "fix:": "debug", "run:": "terminal",
}

BUILD_VERBS = ("create", "add", "build", "implement", "change", "make", "update", "rename", "replace", "remove", "delete", "hide", "show", "set ", "style", "redesign", "refactor", "convert", "insert", "move", "resize", "center", "align", "turn ")
EXPLAIN_SIGNALS = ("explain", "why ", "why?", "how does", "how did", "how do", "what is", "what does", "what are", "tell me about", "describe", "walk me through", "help me understand", "what happened")
REVIEW_SIGNALS = ("review", "audit", "find issues", "check my code", "code review", "look for bugs", "inspect the code", "security check")
TEST_SIGNALS = ("run tests", "run the tests", "run test", "test the", "verify the", "verify it", "does it pass", "are tests passing", "vitest", "jest", "pytest", "playwright", "test suite", "run checks")
DEBUG_SIGNALS = ("fix ", "fix the", "broken", "not working", "doesn't work", "does not work", "crashes", "crash", "failing", "failed", "bug", "debug", "error", "issue with", "there is a problem", "isn't working", "is not working")
TERMINAL_SIGNALS = ("run ", "npm install", "pnpm install", "start server", "terminal", "git status", "git diff", "pnpm dev", "npm run dev", "pip install", "uv sync", "ls ", "cat ")
QUESTION_START = re.compile(r"^(?:what|how|why|where|when|who|which|does|do|is|are|can you explain|could you explain|would you explain)\b", re.IGNORECASE)
ACTION_AFTER_POLITE = re.compile(r"^(?:can|could|would|will)\s+you\s+(?:please\s+)?(create|add|build|implement|change|make|update|rename|replace|remove|delete|hide|show|set|style|fix|run|test|explain|review)", re.IGNORECASE)
QUESTION_WORD_START = re.compile(r"^(?:what|how|why|where|when|who|which|does|do|is|are)\b", re.IGNORECASE)


@dataclass
class ClassificationResult:
    mode: str
    confidence: float
    reasoning: str
    intent_signals: dict = field(default_factory=dict)
    clarification_needed: bool = False

    def to_dict(self) -> dict:
        return {
            "mode": self.mode,
            "confidence": round(self.confidence, 3),
            "reasoning": self.reasoning,
            "clarification_needed": self.clarification_needed,
            "intent_signals": self.intent_signals,
        }


class ModeClassifier:
    """Heuristic + context (+ optional LLM hook) mode classifier."""

    def __init__(self, confidence_threshold: float = 0.7, llm_classifier=None):
        self.confidence_threshold = confidence_threshold
        self.llm_classifier = llm_classifier

    def classify(
        self,
        message: str,
        *,
        history: list[dict] | None = None,
        locked_mode: str | None = None,
        explicit_mode: str | None = None,
        llm_result: dict | None = None,
    ) -> ClassificationResult:
        text = str(message or "").strip()
        lowered = text.lower()
        signals: dict = {"heuristics": {}, "llm_classifier": None, "context_boost": {"applied": False, "reason": None}}

        if locked_mode and locked_mode.lower() in ("chat", "explain", "review", "build", "test", "debug", "terminal"):
            mode = locked_mode.lower()
            result = ClassificationResult(mode=mode, confidence=1.0, reasoning="Explicit user mode lock.", intent_signals={**signals, "final_mode": mode, "final_confidence": 1.0}, clarification_needed=False)
            MODE_CLASSIFICATIONS.labels(mode=mode, confidence_bucket=confidence_bucket(1.0)).inc()
            return result

        marker_mode = None
        for prefix, mapped in EXPLICIT_MARKERS.items():
            if lowered.startswith(prefix):
                marker_mode = mapped
                text = text[len(prefix):].strip()
                lowered = text.lower()
                break
        if explicit_mode and explicit_mode.lower() in ("chat", "explain", "review", "build", "test", "debug", "terminal"):
            marker_mode = explicit_mode.lower()
        if marker_mode:
            signals["heuristics"]["explicit_mode_marker"] = marker_mode
            result = ClassificationResult(mode=marker_mode, confidence=0.99, reasoning=f"Explicit mode marker selected {marker_mode}.", intent_signals={**signals, "final_mode": marker_mode, "final_confidence": 0.99}, clarification_needed=False)
            MODE_CLASSIFICATIONS.labels(mode=marker_mode, confidence_bucket=confidence_bucket(0.99)).inc()
            return result

        greeting = lowered.rstrip("!?., ") in GREETING_PHRASES
        question = bool(QUESTION_START.match(lowered)) or lowered.endswith("?")
        polite_action = ACTION_AFTER_POLITE.match(lowered)
        imperative = lowered.startswith(BUILD_VERBS) or bool(polite_action)
        signals["heuristics"] = {"greeting": greeting, "question": question, "imperative": imperative, "polite_action": bool(polite_action)}

        if greeting and len(lowered.split()) <= 4:
            return self._finish("chat", 0.99, "Greeting/acknowledgement detected.", signals)

        # High-confidence explicit semantic signals.
        if any(signal in lowered for signal in TERMINAL_SIGNALS) and (lowered.startswith(("run ", "npm ", "pnpm ", "yarn ", "git ", "pip ", "uv ", "ls ", "cat ")) or "terminal" in lowered):
            return self._finish("terminal", 0.92, "Terminal command/run request detected.", signals)
        if any(signal in lowered for signal in TEST_SIGNALS) and not imperative:
            return self._finish("test", 0.93, "Test/verification request detected.", signals)
        if any(signal in lowered for signal in REVIEW_SIGNALS):
            return self._finish("review", 0.92, "Review/audit request detected.", signals)
        if any(signal in lowered for signal in DEBUG_SIGNALS):
            if lowered.startswith(("fix", "debug")) or any(word in lowered for word in ("broken", "not working", "doesn't work", "crashes", "failing", "bug", "error", "fix ")):
                return self._finish("debug", 0.9, "Debug/fix request detected.", signals)
        if any(signal in lowered for signal in EXPLAIN_SIGNALS):
            return self._finish("explain", 0.9, "Explanation/question request detected.", signals)
        # "why?", "why did you..." etc after build.
        if lowered in ("why", "why?", "how?", "how so?", "why did you do that?", "why that approach?"):
            return self._finish("explain", 0.9, "Follow-up explanation question detected.", signals)
        # Question starting with what/how/why that is not a polite action request.
        if QUESTION_START.match(lowered) and not polite_action:
            return self._finish("explain", 0.82, "Question-form message classified as explanation.", signals)
        # Build imperative verbs (make/change/add/create/fix handled above).
        if lowered.startswith(("fix", "repair", "resolve")):
            # "fix the header" can be debug if error symptom, else build repair.
            if any(word in lowered for word in ("error", "broken", "not working", "crash", "bug", "failing", "test")):
                return self._finish("debug", 0.88, "Repair of failing behavior detected.", signals)
            return self._finish("build", 0.84, "Fix/change instruction classified as build edit.", signals)
        if imperative or any(lowered.startswith(verb.strip() + " ") or lowered.startswith(verb) for verb in BUILD_VERBS):
            return self._finish("build", 0.9, "Imperative edit instruction detected.", signals)
        if any(verb in lowered for verb in ("rename", "change the", "make the", "add a", "add an", "create a", "update the", "remove the", "delete the")):
            return self._finish("build", 0.86, "Embedded edit instruction detected.", signals)

        # Context boost from previous turns.
        previous = self._previous_mode(history or [])
        if previous == "build" and lowered.startswith(("now ", "also ", "and ", "then ", "next ", "make it", "add ", "do the same")):
            signals["context_boost"] = {"applied": True, "reason": "follow_up_after_build"}
            return self._finish("build", 0.9, "Follow-up after build continues build mode.", signals)
        if previous == "explain" and (question or lowered.endswith("?")):
            signals["context_boost"] = {"applied": True, "reason": "follow_up_after_explain"}
            return self._finish("explain", 0.84, "Follow-up question after explanation continues explain mode.", signals)
        if previous == "build" and lowered.startswith("why"):
            signals["context_boost"] = {"applied": True, "reason": "why_after_build"}
            return self._finish("explain", 0.88, "Why-question after build references previous work.", signals)

        llm_payload = llm_result or (self.llm_classifier(text) if callable(self.llm_classifier) else None)
        if isinstance(llm_payload, dict) and llm_payload.get("mode") in ("chat", "explain", "review", "build", "test", "debug", "terminal"):
            confidence = float(llm_payload.get("confidence", 0.5))
            signals["llm_classifier"] = {"mode": llm_payload.get("mode"), "confidence": confidence}
            if confidence >= self.confidence_threshold:
                return self._finish(str(llm_payload["mode"]), confidence, str(llm_payload.get("reasoning") or "LLM classifier result."), signals)
            return ClassificationResult(mode="chat", confidence=confidence, reasoning="Ambiguous request — clarification needed.", intent_signals={**signals, "final_mode": "chat", "final_confidence": confidence}, clarification_needed=True)

        # Task word "add ... route/api" etc.
        if re.search(r"\b(create|add|implement|make|build|update|change)\b", lowered):
            return self._finish("build", 0.84, "Contains build-style action keyword.", signals)
        if re.search(r"\b(test|verify)\b", lowered):
            return self._finish("test", 0.78, "Contains test keyword.", signals)
        if re.search(r"\b(fix|error|bug|broken)\b", lowered):
            return self._finish("debug", 0.8, "Contains debug keyword.", signals)
        if question:
            return self._finish("explain", 0.78, "Question-form message.", signals)
        return ClassificationResult(mode="chat", confidence=0.45, reasoning="Ambiguous request — clarify before editing.", intent_signals={**signals, "final_mode": "chat", "final_confidence": 0.45}, clarification_needed=True)

    def _finish(self, mode: str, confidence: float, reasoning: str, signals: dict) -> ClassificationResult:
        payload = {**signals, "final_mode": mode, "final_confidence": confidence}
        MODE_CLASSIFICATIONS.labels(mode=mode, confidence_bucket=confidence_bucket(confidence)).inc()
        return ClassificationResult(mode=mode, confidence=confidence, reasoning=reasoning, intent_signals=payload, clarification_needed=confidence < self.confidence_threshold)

    @staticmethod
    def _previous_mode(history: list[dict]) -> str | None:
        for item in reversed(history):
            if isinstance(item, dict):
                mode = item.get("mode") or item.get("final_mode")
                if mode:
                    return str(mode)
        return None


def classify_intent(message: str, *, history: list[dict] | None = None, locked_mode: str | None = None, explicit_mode: str | None = None, confidence_threshold: float = 0.7) -> dict:
    result = ModeClassifier(confidence_threshold=confidence_threshold).classify(message, history=history, locked_mode=locked_mode, explicit_mode=explicit_mode)
    return result.to_dict()


def classifier_from_config():
    from studio_engine.config import get_settings
    settings = get_settings()
    return ModeClassifier(confidence_threshold=settings.classifier_confidence_threshold)
