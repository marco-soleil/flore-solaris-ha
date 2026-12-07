"""Find Flore Solaris trackers on the IPv4 networks used by Home Assistant."""

import asyncio
import re
from ipaddress import IPv4Address, IPv4Interface, IPv4Network

from aiohttp import ClientError, ClientSession, ClientTimeout, DummyCookieJar

from homeassistant.components import network
from homeassistant.core import HomeAssistant

_LOCAL_NETWORKS = tuple(
    map(IPv4Network, ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"))
)
_MAC_ADDRESS = re.compile(r"[0-9a-f]{2}(?::[0-9a-f]{2}){5}", re.IGNORECASE)
_LOGIN_TITLE = b"<title>Connexion - Traqueur Solaire Flore Solaris</title>"


async def async_discover_trackers(hass: HomeAssistant) -> dict[str, str | None]:
    """Return tracker addresses and, where public, their stable device IDs."""
    local_addresses = set()
    subnets = set()
    for adapter in await network.async_get_adapters(hass):
        for ipv4 in adapter["ipv4"]:
            address = IPv4Address(ipv4["address"])
            local_addresses.add(address)
            if adapter["enabled"] and any(address in subnet for subnet in _LOCAL_NETWORKS):
                # On wider networks, search only the /24 containing this adapter.
                prefix = max(24, ipv4["network_prefix"])
                subnets.add(IPv4Interface((address, prefix)).network)

    candidates = sorted({host for subnet in subnets for host in subnet.hosts()} - local_addresses)
    if not candidates:
        return {}

    limit = asyncio.Semaphore(64)
    timeout = ClientTimeout(total=2, connect=0.8)
    async with ClientSession(timeout=timeout, cookie_jar=DummyCookieJar()) as session:
        results = await asyncio.gather(
            *(_probe(session, limit, f"http://{address}") for address in candidates)
        )
    return dict(result for result in results if result is not None)


async def _probe(
    session: ClientSession, limit: asyncio.Semaphore, address: str
) -> tuple[str, str | None] | None:
    """Check the existing read-only statistics route or the branded login page."""
    async with limit:
        try:
            async with session.get(
                f"{address}/data_stats_static.json", allow_redirects=False
            ) as response:
                if response.status == 200 and response.content_type == "application/json":
                    data = await response.json()
                    if isinstance(data, dict):
                        device_id = data.get("ESP_ID")
                        if (
                            isinstance(device_id, str)
                            and _MAC_ADDRESS.fullmatch(device_id)
                            and isinstance(data.get("NumVersion"), str)
                        ):
                            return address, device_id.lower()
                if response.status != 302 or response.headers.get("Location") != "/login":
                    return None

            async with session.get(f"{address}/login", allow_redirects=False) as response:
                if response.status == 200 and _LOGIN_TITLE in await response.read():
                    return address, None
        except (ClientError, TimeoutError, ValueError):
            return None

    return None
