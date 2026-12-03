"""Checkout payment call. Synthetic fixture: not real code."""
import requests


def settle(order_id: str) -> dict:
    response = requests.post("http://settlement/v1/settle", json={"order": order_id}, timeout=2)
    return response.json()
