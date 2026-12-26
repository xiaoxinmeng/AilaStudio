"""Incremental reasoning-tag splitter for the local OpenAI-compatible proxy.

Aila engines may put chain-of-thought and the final answer in one content stream.
The splitter only promotes a *leading* <think> block, tolerates tags/whitespace
fragmented across deltas, and passes ordinary XML/code containing tags untouched.
"""

OPEN_TAG = "<think>"
CLOSE_TAG = "</think>"


class ThinkTagSplitter:
    """Return ordered ("reasoning"|"content", text) events without losing chunks."""

    def __init__(self):
        self.state = "detect"
        self.buffer = ""
        self.saw_reasoning = False

    def feed(self, text):
        if not isinstance(text, str) or not text:
            return []
        self.buffer += text
        return self._drain(final=False)

    def finish(self):
        events = self._drain(final=True)
        self.buffer = ""
        return events

    def _drain(self, final):
        events = []
        while True:
            if self.state == "detect":
                trimmed = self.buffer.lstrip()
                if not trimmed:
                    if final and self.buffer:
                        events.append(("content", self.buffer))
                        self.buffer = ""
                    return events
                if trimmed.startswith(OPEN_TAG):
                    self.buffer = trimmed[len(OPEN_TAG):]
                    self.saw_reasoning = True
                    self.state = "reasoning"
                    continue
                if not final and OPEN_TAG.startswith(trimmed):
                    return events
                events.append(("content", self.buffer))
                self.buffer = ""
                self.state = "content"
                return events
            if self.state == "reasoning":
                index = self.buffer.find(CLOSE_TAG)
                if index >= 0:
                    if index:
                        events.append(("reasoning", self.buffer[:index]))
                    self.buffer = self.buffer[index + len(CLOSE_TAG):]
                    self.state = "content"
                    continue
                if final:
                    if self.buffer:
                        events.append(("reasoning", self.buffer))
                        self.buffer = ""
                    return events
                # Hold only a suffix that could be the beginning of a close tag.
                keep = 0
                for length in range(min(len(self.buffer), len(CLOSE_TAG) - 1), 0, -1):
                    if CLOSE_TAG.startswith(self.buffer[-length:]):
                        keep = length
                        break
                emit = len(self.buffer) - keep
                if emit:
                    events.append(("reasoning", self.buffer[:emit]))
                    self.buffer = self.buffer[emit:]
                return events
            if self.buffer:
                events.append(("content", self.buffer))
                self.buffer = ""
            return events


def split_reasoning_text(text):
    """Return (reasoning, content, separated) for a complete response."""
    if not isinstance(text, str) or not text:
        return "", text if isinstance(text, str) else "", False
    splitter = ThinkTagSplitter()
    events = splitter.feed(text) + splitter.finish()
    # Empty reasoning (<think></think>answer) still counts as a promoted block.
    separated = splitter.saw_reasoning
    reasoning = "".join(value for channel, value in events if channel == "reasoning")
    content = "".join(value for channel, value in events if channel == "content")
    return reasoning, content, separated


def separate_nonstream_result(result):
    """Promote leading <think> content in a chat completion object in place."""
    if not isinstance(result, dict):
        return False
    choices = result.get("choices")
    if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
        return False
    message = choices[0].get("message")
    if not isinstance(message, dict):
        return False
    if message.get("reasoning_content"):
        return False
    raw = message.get("content")
    reasoning, content, separated = split_reasoning_text(raw)
    if not separated:
        return False
    if reasoning:
        message["reasoning_content"] = reasoning
    # Return only the final answer as content; the block itself was reasoning.
    message["content"] = content
    return True
