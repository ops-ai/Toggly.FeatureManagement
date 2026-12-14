"""Flag evaluation against the Toggly definitions HTTP API contract.

Serves realistic definitions / { defs } payloads over a real local HTTP server
and asserts evaluation through the public ``TogglyClient`` surface (not mocks of
internal parsers/evaluators). Parity with Node ``api-contract-evaluation`` tests.
"""

from __future__ import annotations

import json
from http.server import BaseHTTPRequestHandler, HTTPServer
from threading import Thread
from typing import Any, Callable
from urllib.parse import urlparse

import pytest

from toggly import EvaluationContext, TogglyClient, TogglyConfig

DEFINITIONS: list[dict[str, Any]] = [
    {"featureKey": "always-on", "filters": [{"name": "AlwaysOn", "parameters": {}}]},
    {"featureKey": "always-off", "filters": [{"name": "AlwaysOff", "parameters": {}}]},
    {
        "featureKey": "beta",
        "filters": [
            {
                "name": "Targeting",
                "parameters": {
                    "Audience.Users:0": "alice",
                    "Audience.DefaultRolloutPercentage": 0,
                },
            }
        ],
    },
    {
        "featureKey": "pct-full",
        "filters": [{"name": "Percentage", "parameters": {"Value": 100}}],
    },
]


class _DefinitionsHandler(BaseHTTPRequestHandler):
    """Serve a mutable definitions body and record the last request path."""

    body_factory: Callable[[], str] = staticmethod(lambda: "[]")
    last_path: str | None = None

    def do_GET(self) -> None:  # noqa: N802
        type(self).last_path = self.path
        payload = type(self).body_factory().encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("ETag", '"contract-rev-1"')
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A003
        return


@pytest.fixture()
def definitions_server():
    """Start a definitions HTTP server with a replaceable body factory."""
    body = {"value": json.dumps(DEFINITIONS)}

    def body_factory() -> str:
        return body["value"]

    _DefinitionsHandler.body_factory = staticmethod(body_factory)
    _DefinitionsHandler.last_path = None
    server = HTTPServer(("127.0.0.1", 0), _DefinitionsHandler)
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    base_url = f"http://127.0.0.1:{server.server_port}"
    try:
        yield {
            "base_url": base_url,
            "set_body": lambda value: body.__setitem__("value", value),
            "last_path": lambda: _DefinitionsHandler.last_path,
        }
    finally:
        server.shutdown()


def _client(base_url: str, **kwargs: Any) -> TogglyClient:
    config = TogglyConfig(
        app_key=kwargs.pop("app_key", "contract-app"),
        environment=kwargs.pop("environment", "Production"),
        base_url=base_url,
        identity=kwargs.pop("identity", "bob"),
        use_signed_definitions=False,
        enable_live_updates=False,
        enable_usage_tracking=False,
        enable_metrics=False,
        disable_background_refresh=True,
        refresh_interval=0,
        register_contexts_on_startup=False,
        **kwargs,
    )
    return TogglyClient(config)


def test_evaluates_flags_from_bare_definitions_array(definitions_server) -> None:
    """Unsigned /definitions/ array payload evaluates through public APIs."""
    client = _client(definitions_server["base_url"])
    try:
        response = client.init()
        assert response.error is None

        path = definitions_server["last_path"]()
        assert path is not None
        assert urlparse(path).path == "/definitions/contract-app/Production"

        assert client.is_enabled("always-on") is True
        assert client.is_enabled("always-off") is False
        assert client.is_enabled("beta") is False
        assert (
            client.is_enabled("beta", EvaluationContext(identity="alice")) is True
        )
        assert client.is_enabled("pct-full") is True
        assert client.is_enabled("missing") is False
    finally:
        client.close()


def test_evaluates_flags_from_defs_envelope(definitions_server) -> None:
    """Unsigned { defs } envelope matches the definitions API contract shape."""
    definitions_server["set_body"](json.dumps({"defs": DEFINITIONS}))
    client = _client(definitions_server["base_url"], environment="Staging", identity="bob")
    try:
        response = client.init()
        assert response.error is None

        path = definitions_server["last_path"]()
        assert path is not None
        assert urlparse(path).path == "/definitions/contract-app/Staging"
        assert len(client.feature_flags) >= 4

        assert client.is_enabled("always-on") is True
        assert client.is_enabled("always-off") is False
        assert client.is_enabled("beta") is False
        assert (
            client.is_enabled("beta", EvaluationContext(identity="alice")) is True
        )
        assert client.is_enabled("pct-full") is True
    finally:
        client.close()


def test_refresh_re_evaluates_when_definitions_body_changes(definitions_server) -> None:
    """refresh() re-fetches definitions and flips evaluation through the public API."""
    definitions_server["set_body"](
        json.dumps(
            {
                "defs": [
                    {
                        "featureKey": "flip",
                        "filters": [{"name": "AlwaysOn", "parameters": {}}],
                    }
                ]
            }
        )
    )
    client = _client(definitions_server["base_url"], identity=None)
    try:
        response = client.init()
        assert response.error is None
        assert client.is_enabled("flip") is True

        definitions_server["set_body"](
            json.dumps(
                {
                    "defs": [
                        {
                            "featureKey": "flip",
                            "filters": [{"name": "AlwaysOff", "parameters": {}}],
                        }
                    ]
                }
            )
        )
        refreshed = client.refresh()
        assert refreshed.error is None
        assert client.is_enabled("flip") is False
    finally:
        client.close()

