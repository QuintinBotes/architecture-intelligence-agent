"""Settlement service. Synthetic fixture: not real code."""
from flask import Flask, request

app = Flask(__name__)


@app.post("/v1/settle")
def settle():
    body = request.get_json()
    return {"order": body["order"], "status": "settled"}
