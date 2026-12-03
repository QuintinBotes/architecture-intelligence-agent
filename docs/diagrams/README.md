# Editable architecture views

These six Mermaid source files describe the proposed agent, not a customer's architecture. They can be edited in a text editor and rendered locally; no hosted diagram service is needed. The labels identify boundaries and data direction rather than claiming formal C4 notation.

| File | Question | Reader |
|---|---|---|
| `context.mmd` | Who interacts with the agent and which external systems can it read? | Sponsor, architect |
| `containers.mmd` | Which deployables own which responsibilities? | Implementer |
| `runtime.mmd` | What happens when declared and observed evidence disagree? | Reviewer, test engineer |
| `ingestion.mmd` | How are retries, revisions and checkpoints related? | Connector owner |
| `deployment.mmd` | Where do data, keys and optional egress live? | Platform owner |
| `security-flow.mmd` | Where is authority checked and where can information leave? | Security reviewer |

Target-system diagrams are different outputs. Generate their node and edge labels from authorized claim handles; include a view ID, scope, snapshot IDs, date and legend distinguishing observed, declared, inferred and proposed. Use paired views with stable IDs and layout ordering. Do not encode evidence class by color alone.
