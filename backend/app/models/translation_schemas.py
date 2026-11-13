from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator


Language = Literal["zh", "en", "ja", "ko", "fr", "de", "es"]
Source = Literal["mic", "system"]


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class TrackConfig(StrictModel):
    source: Source
    source_language: Language
    target_language: Language

    @model_validator(mode="after")
    def distinct_languages(self):
        if self.source_language == self.target_language:
            raise ValueError("源语言与目标语言必须不同")
        return self


class CreateTranslationSession(StrictModel):
    title: str = Field(default="翻译会话", min_length=1, max_length=200)
    tracks: list[TrackConfig] = Field(min_length=1, max_length=2)
    glossary_id: UUID | None = None
    client_request_id: str | None = Field(default=None, min_length=1, max_length=100)

    @model_validator(mode="after")
    def unique_sources(self):
        if len({t.source for t in self.tracks}) != len(self.tracks):
            raise ValueError("每个音轨只能配置一次")
        return self


class SessionPatch(StrictModel):
    title: str = Field(min_length=1, max_length=200)


class GlossaryInput(StrictModel):
    name: str = Field(min_length=1, max_length=100)


class EntryInput(StrictModel):
    source_language: Language
    target_language: Language
    source_term: str = Field(min_length=1, max_length=200)
    target_term: str = Field(min_length=1, max_length=200)
    note: str = Field(default="", max_length=500)

    @model_validator(mode="after")
    def distinct_languages(self):
        if self.source_language == self.target_language:
            raise ValueError("源语言与目标语言必须不同")
        return self


class PreferenceInput(StrictModel):
    tracks: list[TrackConfig] = Field(min_length=1, max_length=2)
    glossary_id: UUID | None = None

    @model_validator(mode="after")
    def unique_sources(self):
        if len({t.source for t in self.tracks}) != len(self.tracks):
            raise ValueError("每个音轨只能配置一次")
        return self


class ClientHello(StrictModel):
    type: Literal["client.hello"]
    protocol: Literal["translation.v1"]


class SessionCommand(StrictModel):
    type: Literal["session.start", "session.pause", "session.resume", "session.stop"]
    session_id: UUID
    command_id: str = Field(min_length=1, max_length=100)
