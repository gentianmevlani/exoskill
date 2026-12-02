domain InvoicePartialPaymentsAbility {
  version: "1.0.0"

  enum InvoiceStatus {
    OPEN
    PARTIALLY_PAID
    PAID
    VOID
  }

  entity Invoice {
    id: UUID [primary, immutable]
    totalCents: Int
    paidCents: Int
    status: InvoiceStatus [default: "OPEN"]
    lifecycle {
      OPEN -> PARTIALLY_PAID
      OPEN -> PAID
      OPEN -> VOID
      PARTIALLY_PAID -> PARTIALLY_PAID
      PARTIALLY_PAID -> PAID
    }
    invariants {
      paidCents >= 0
      paidCents <= totalCents
    }
  }

  behavior RecordPayment {
    input {
      invoiceId: UUID
      paymentId: String
      amountCents: Int
    }
    output {
      success: Invoice
    }
    preconditions {
      input.amountCents > 0
    }
    postconditions {
      success implies {
        result.paidCents <= result.totalCents
      }
    }
    invariants {
      no_overpayment
      idempotent_payment
      idempotent_amount_consistent
      atomic_on_failure
      existing_records_preserved
      ledger_sum_matches_paid
      status_matches_balance
    }
  }
}
