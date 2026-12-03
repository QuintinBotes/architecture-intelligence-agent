"""Legacy settlement service serving the same route. Synthetic fixture: not real code."""
from flask import Flask

app = Flask(__name__)


@app.post("/v1/settle")
def settle():
    return {"status": "settled"}
