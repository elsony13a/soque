{
  "Comment": "Souqy returns, slice 3. Requested -> WaitForReview -> Choice -> Rejected | Approved -> WaitForPickup -> Choice on resellable -> Restock -> Refund -> Done (resellable) or Refund -> Done (not resellable). Nobody answers the pickup within the window -> PickupTimedOut. Every MySQL write stays in the backend; the steps here only record status in DynamoDB, so nothing can restock twice. The Lambda ARN is injected by Terraform (templatefile), so nothing here is account specific.",
  "StartAt": "Requested",
  "States": {
    "Requested": {
      "Type": "Task",
      "Comment": "Records the request in DynamoDB (pk return#<id>, sk status).",
      "Resource": "arn:aws:states:::lambda:invoke",
      "Parameters": {
        "FunctionName": "${returns_lambda_arn}",
        "Payload": {
          "step": "requested",
          "returnId.$": "$.returnId",
          "orderId.$": "$.orderId",
          "amountCents.$": "$.amountCents"
        }
      },
      "ResultSelector": {
        "status.$": "$.Payload.status",
        "updatedAt.$": "$.Payload.updatedAt"
      },
      "ResultPath": "$.requested",
      "Retry": [
        {
          "ErrorEquals": [
            "Lambda.ServiceException",
            "Lambda.AWSLambdaException",
            "Lambda.SdkClientException",
            "States.TaskFailed"
          ],
          "IntervalSeconds": 2,
          "MaxAttempts": 2,
          "BackoffRate": 2
        }
      ],
      "Next": "WaitForReview"
    },
    "WaitForReview": {
      "Type": "Task",
      "Comment": "Stops here and waits for a person. Nothing runs and nothing is billed while it waits. 7 days: a review is manual work, and 900 seconds was short enough to fail a real queue overnight.",
      "Resource": "arn:aws:states:::lambda:invoke.waitForTaskToken",
      "Parameters": {
        "FunctionName": "${returns_lambda_arn}",
        "Payload": {
          "step": "waitForReview",
          "returnId.$": "$.returnId",
          "taskToken.$": "$$.Task.Token"
        }
      },
      "TimeoutSeconds": 604800,
      "ResultPath": "$.review",
      "Catch": [
        {
          "ErrorEquals": [
            "States.Timeout"
          ],
          "ResultPath": "$.error",
          "Next": "ReviewTimedOut"
        }
      ],
      "Next": "ReviewDecision"
    },
    "ReviewDecision": {
      "Type": "Choice",
      "Comment": "The team's answer picks the branch. The answer arrives as the output of SendTaskSuccess.",
      "Choices": [
        {
          "Variable": "$.review.decision",
          "IsPresent": false,
          "Next": "ReviewTimedOut"
        },
        {
          "Variable": "$.review.decision",
          "StringEquals": "rejected",
          "Next": "Rejected"
        }
      ],
      "Default": "Approved"
    },
    "Rejected": {
      "Type": "Task",
      "Comment": "Rejected branch. Ends the workflow.",
      "Resource": "arn:aws:states:::lambda:invoke",
      "Parameters": {
        "FunctionName": "${returns_lambda_arn}",
        "Payload": {
          "step": "rejected",
          "returnId.$": "$.returnId",
          "review.$": "$.review"
        }
      },
      "ResultSelector": {
        "status.$": "$.Payload.status"
      },
      "ResultPath": "$.rejected",
      "End": true
    },
    "Approved": {
      "Type": "Task",
      "Comment": "Approved branch: the buyer now has to ship the item back. Notifications belong here later.",
      "Resource": "arn:aws:states:::lambda:invoke",
      "Parameters": {
        "FunctionName": "${returns_lambda_arn}",
        "Payload": {
          "step": "approved",
          "returnId.$": "$.returnId",
          "review.$": "$.review"
        }
      },
      "ResultSelector": {
        "status.$": "$.Payload.status"
      },
      "ResultPath": "$.approved",
      "Next": "WaitForPickup"
    },
    "WaitForPickup": {
      "Type": "Task",
      "Comment": "The second human wait: the item has to physically arrive. The token is stored at return#<id> / task#pickup, and the backend answers it from POST /api/team/returns/:id/received. 14 days, not 900 seconds: shipping takes days.",
      "Resource": "arn:aws:states:::lambda:invoke.waitForTaskToken",
      "Parameters": {
        "FunctionName": "${returns_lambda_arn}",
        "Payload": {
          "step": "waitForPickup",
          "returnId.$": "$.returnId",
          "taskToken.$": "$$.Task.Token"
        }
      },
      "TimeoutSeconds": 1209600,
      "ResultPath": "$.pickup",
      "Catch": [
        {
          "ErrorEquals": [
            "States.Timeout"
          ],
          "ResultPath": "$.error",
          "Next": "PickupTimedOut"
        }
      ],
      "Next": "PickupDecision"
    },
    "PickupDecision": {
      "Type": "Choice",
      "Comment": "resellable comes from the team when they inspect the item. Only a real boolean continues: a missing or non-boolean field must not guess, because guessing true would restock something broken and guessing false would throw away good stock.",
      "Choices": [
        {
          "Variable": "$.pickup.resellable",
          "IsPresent": false,
          "Next": "PickupTimedOut"
        },
        {
          "Variable": "$.pickup.resellable",
          "BooleanEquals": true,
          "Next": "Restock"
        },
        {
          "Variable": "$.pickup.resellable",
          "BooleanEquals": false,
          "Next": "Refund"
        }
      ],
      "Default": "PickupTimedOut"
    },
    "Restock": {
      "Type": "Task",
      "Comment": "Status marker only. The real restock is UPDATE products SET stock = stock + ? in the backend, inside the transaction that flips the return to refund_pending, and it runs only when resellable is true. It never runs here, so there is no second restock path.",
      "Resource": "arn:aws:states:::lambda:invoke",
      "Parameters": {
        "FunctionName": "${returns_lambda_arn}",
        "Payload": {
          "step": "restock",
          "returnId.$": "$.returnId"
        }
      },
      "ResultSelector": {
        "restocked.$": "$.Payload.restocked",
        "stubbed.$": "$.Payload.stubbed"
      },
      "ResultPath": "$.restock",
      "Next": "Refund"
    },
    "Refund": {
      "Type": "Task",
      "Comment": "Status marker only: the backend calls the gateway (REFUND_MODE=mock today) with returns.refund_key as the idempotency key. No Retry here on purpose: a retried refund can pay twice.",
      "Resource": "arn:aws:states:::lambda:invoke",
      "Parameters": {
        "FunctionName": "${returns_lambda_arn}",
        "Payload": {
          "step": "refund",
          "returnId.$": "$.returnId",
          "amountCents.$": "$.amountCents"
        }
      },
      "ResultSelector": {
        "refundRef.$": "$.Payload.refundRef",
        "mock.$": "$.Payload.mock",
        "status.$": "$.Payload.status"
      },
      "ResultPath": "$.refund",
      "Next": "Done"
    },
    "Done": {
      "Type": "Succeed",
      "Comment": "The workflow finished normally."
    },
    "PickupTimedOut": {
      "Type": "Task",
      "Comment": "Either nobody marked the item received inside the pickup window, or the answer had no resellable field. Records the status, then fails the execution so it is visible in the console.",
      "Resource": "arn:aws:states:::lambda:invoke",
      "Parameters": {
        "FunctionName": "${returns_lambda_arn}",
        "Payload": {
          "step": "pickupTimedOut",
          "returnId.$": "$.returnId"
        }
      },
      "ResultSelector": {
        "status.$": "$.Payload.status"
      },
      "ResultPath": "$.pickupTimeout",
      "Next": "PickupExpired"
    },
    "PickupExpired": {
      "Type": "Fail",
      "Error": "PickupTimedOut",
      "Cause": "The pickup task token was never sent: either the item was not marked received inside the pickup window, or the answer carried no resellable field. The return is still in MySQL as 'approved', so the team can finish it from the Returns queue; only the execution is lost."
    },
    "ReviewTimedOut": {
      "Type": "Fail",
      "Error": "ReviewTimedOut",
      "Cause": "Nobody sent the review task token inside the review window, or the answer had no decision field. The return is still 'requested' in MySQL."
    }
  }
}
