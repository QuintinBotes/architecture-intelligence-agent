---
id: ADR-7
status: accepted
date: 2026-10-15
---
# ADR-7 Settlement is requested asynchronously

## Context

Checkout calls settlement synchronously today, so a settlement outage fails checkout.

## Decision

In production, checkout publishes SettlementRequested asynchronously.
Settlement consumes SettlementRequested.
Target date: 2027-Q1.
