#!/usr/bin/env bash
# Monthly restore drill (P6 plan §1.6). Restores the database to a point a few minutes ago
# into a temporary instance, checks it, records how long it took, then deletes it.
#
#   ENV=staging ./infra/scripts/restore-drill.sh
#
# Needs: the AWS CLI signed in with rights to restore RDS and run ECS tasks; Terraform
# outputs of the environment (read below). Writes a report to stdout; paste it into
# docs/load-test-results.md ("Restore drills") or attach it to the monthly check.
#
# What the check task does (apps/api/src/scripts/restore-check.ts, run against the copy):
#   - row counts of the main tables, compared with the live database
#   - a sample of encrypted columns decrypts with the current key
#   - erasures recorded since the restore point are applied again (GDPR, see runbook)
set -euo pipefail

ENV=${ENV:?set ENV=staging or production}
REGION=${AWS_REGION:-eu-west-1}
TF_DIR="$(dirname "$0")/../terraform/envs/$ENV"
out() { terraform -chdir="$TF_DIR" output -raw "$1"; }

SOURCE=$(out db_instance)
CLUSTER=$(out cluster)
SUBNETS=$(terraform -chdir="$TF_DIR" output -json private_subnets | tr -d '[] "\n')
SG=$(out task_security_group)
TARGET="${SOURCE}-drill-$(date -u +%Y%m%d%H%M)"
RESTORE_TO=$(date -u -d '-10 minutes' +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -v-10M +%Y-%m-%dT%H:%M:%SZ)

echo "Restore drill: $SOURCE → $TARGET at $RESTORE_TO ($ENV)"
START=$(date +%s)

SRC_JSON=$(aws rds describe-db-instances --region "$REGION" --db-instance-identifier "$SOURCE" --query 'DBInstances[0]')
SUBNET_GROUP=$(echo "$SRC_JSON" | python3 -c 'import json,sys;print(json.load(sys.stdin)["DBSubnetGroup"]["DBSubnetGroupName"])')
VPC_SGS=$(echo "$SRC_JSON" | python3 -c 'import json,sys;print(" ".join(g["VpcSecurityGroupId"] for g in json.load(sys.stdin)["VpcSecurityGroups"]))')
PARAMS=$(echo "$SRC_JSON" | python3 -c 'import json,sys;print(json.load(sys.stdin)["DBParameterGroups"][0]["DBParameterGroupName"])')

# shellcheck disable=SC2086 # VPC_SGS holds one argument per security group
aws rds restore-db-instance-to-point-in-time --region "$REGION" \
  --source-db-instance-identifier "$SOURCE" --target-db-instance-identifier "$TARGET" \
  --restore-time "$RESTORE_TO" --db-subnet-group-name "$SUBNET_GROUP" \
  --vpc-security-group-ids $VPC_SGS --db-parameter-group-name "$PARAMS" \
  --no-multi-az --no-publicly-accessible --no-deletion-protection \
  --tags Key=purpose,Value=restore-drill >/dev/null

cleanup() {
  echo "Deleting $TARGET"
  aws rds delete-db-instance --region "$REGION" --db-instance-identifier "$TARGET" --skip-final-snapshot --delete-automated-backups >/dev/null || true
}
trap cleanup EXIT

aws rds wait db-instance-available --region "$REGION" --db-instance-identifier "$TARGET"
RESTORED=$(date +%s)
DRILL_HOST=$(aws rds describe-db-instances --region "$REGION" --db-instance-identifier "$TARGET" --query 'DBInstances[0].Endpoint.Address' --output text)

# The check runs inside the VPC as a one-off task of the migrate image, pointed at the copy.
TASK_DEF=$(out migrate_task_family)
OVERRIDES=$(cat <<JSON
{"containerOverrides":[{"name":"migrate","command":["node","dist/scripts/restore-check.js"],
 "environment":[{"name":"DRILL_DB_HOST","value":"$DRILL_HOST"},{"name":"DRILL_RESTORE_TIME","value":"$RESTORE_TO"}]}]}
JSON
)
TASK=$(aws ecs run-task --region "$REGION" --cluster "$CLUSTER" --task-definition "$TASK_DEF" --launch-type FARGATE \
  --network-configuration "awsvpcConfiguration={subnets=[$SUBNETS],securityGroups=[$SG],assignPublicIp=DISABLED}" \
  --overrides "$OVERRIDES" --query 'tasks[0].taskArn' --output text)
aws ecs wait tasks-stopped --region "$REGION" --cluster "$CLUSTER" --tasks "$TASK"
CODE=$(aws ecs describe-tasks --region "$REGION" --cluster "$CLUSTER" --tasks "$TASK" --query 'tasks[0].containers[0].exitCode' --output text)
CHECKED=$(date +%s)

echo
echo "── Restore drill report ($ENV, $(date -u +%Y-%m-%d)) ──"
echo "Restore point:        $RESTORE_TO (RPO target ≤ 5 min: point-in-time restore)"
echo "Restore took:         $(( (RESTORED - START) / 60 )) min"
echo "Checks took:          $(( (CHECKED - RESTORED) / 60 )) min"
echo "Total (RTO target 60): $(( (CHECKED - START) / 60 )) min"
echo "Check task exit code: $CODE (logs: /leadpilot/$ENV/migrate, stream migrate/migrate/${TASK##*/})"
if [ "$CODE" = "0" ]; then
  echo "RESULT: PASS"
else
  echo "RESULT: FAIL"
  exit 1
fi
