"""The MCP server behind ``/mcp`` (STU-918): one tool, ``ping``.

``build_mcp_server`` makes a fresh server on every call. The SDK's session manager
can be run only once per instance, and the app's lifespan runs once per process
start (many times in a test process), so each run builds its own.
"""
from mcp.server.mcpserver import MCPServer
from mcp_types import ToolAnnotations

PING_REPLY = "connected"


def ping_handler() -> str:
    """What ``ping`` answers. Reads nothing and returns no user data."""
    return PING_REPLY


def _ping() -> str:
    # Looked up on every call so the handler can be swapped (a test counts the calls).
    return ping_handler()


def build_mcp_server() -> MCPServer:
    server = MCPServer("tally-and-trace")
    server.add_tool(
        _ping,
        name="ping",
        description="Check that the connector is signed in. Returns the text 'connected'.",
        annotations=ToolAnnotations(readOnlyHint=True),
        structured_output=False,
    )
    return server
