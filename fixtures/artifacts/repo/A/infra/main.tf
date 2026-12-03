resource "aws_sqs_queue" "settlement_requested" {
  name = "settlement-requested"
}

module "network" {
  source = "git::https://git.x.test/modules/network.git?ref=v1.2.0"
}

resource "aws_s3_bucket" "ledger" {
  bucket = "ledger-${var.env}"
}
