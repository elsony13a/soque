resource "aws_sfn_state_machine" "returns" {
  name     = "soq"
  role_arn = aws_iam_role.sfn.arn

  # The ASL is the current deployed one (Requested -> WaitForReview -> Approved ->
  # WaitForPickup -> Restock? -> Refund -> Done). Only the Lambda ARN is templated,
  # so the definition never points at a hardcoded account.
  definition = templatefile("${path.module}/returns-flow.asl.json.tpl", {
    returns_lambda_arn = aws_lambda_function.returns.arn
  })

  type = "STANDARD"

   logging_configuration {
    log_destination        = "${aws_cloudwatch_log_group.sfn.arn}:*"
    include_execution_data = false
    level                  = "ERROR"
  }
}
