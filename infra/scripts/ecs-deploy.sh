#!/usr/bin/env bash
# Rolls a new image tag out to one environment's ECS services (used by .github/workflows/deploy.yml;
# an admin can run it the same way). Order: migration task first; if it fails, nothing else changes.
#
#   ENV=staging TAG=<git sha> REGISTRY=<account>.dkr.ecr.eu-west-1.amazonaws.com ./infra/scripts/ecs-deploy.sh
#
# Each service gets a new task-definition revision with only its app image changed (the
# collector sidecar, env and secrets stay as Terraform set them). ECS rolls tasks over with
# the deployment circuit breaker on, so a release that fails health checks rolls back.
set -euo pipefail

ENV=${ENV:?staging or production}
TAG=${TAG:?image tag}
REGISTRY=${REGISTRY:?ECR registry}
REGION=${AWS_REGION:-eu-west-1}
CLUSTER="leadpilot-$ENV"
SERVICES=(web api api-worker extractor extractor-worker agents)

image_for() {
  case "$1" in
    web) echo "$REGISTRY/leadpilot/web:$TAG-$ENV" ;;
    api | api-worker) echo "$REGISTRY/leadpilot/api:$TAG" ;;
    extractor | extractor-worker) echo "$REGISTRY/leadpilot/extractor:$TAG" ;;
    agents) echo "$REGISTRY/leadpilot/agents:$TAG" ;;
    migrate) echo "$REGISTRY/leadpilot/migrate:$TAG" ;;
  esac
}

# Registers a copy of the family's latest revision with the app container's image swapped.
new_revision() {
  local family=$1 container=$2 image=$3
  aws ecs describe-task-definition --region "$REGION" --task-definition "$family" --query taskDefinition --output json |
    jq --arg c "$container" --arg i "$image" '
      .containerDefinitions |= map(if .name == $c then .image = $i else . end)
      | del(.taskDefinitionArn, .revision, .status, .requiresAttributes, .compatibilities, .registeredAt, .registeredBy, .deregisteredAt)' \
    >"$RUNNER_TEMP_DIR/td.json"
  aws ecs register-task-definition --region "$REGION" --cli-input-json "file://$RUNNER_TEMP_DIR/td.json" \
    --query taskDefinition.taskDefinitionArn --output text
}

RUNNER_TEMP_DIR=$(mktemp -d)
trap 'rm -rf "$RUNNER_TEMP_DIR"' EXIT

echo "::group::Migration"
MIGRATE_TD=$(new_revision "$CLUSTER-migrate" migrate "$(image_for migrate)")
# Same subnets and security group as the api service.
NET=$(aws ecs describe-services --region "$REGION" --cluster "$CLUSTER" --services api \
  --query 'services[0].networkConfiguration' --output json)
TASK=$(aws ecs run-task --region "$REGION" --cluster "$CLUSTER" --task-definition "$MIGRATE_TD" \
  --launch-type FARGATE --network-configuration "$NET" --started-by "deploy-$TAG" \
  --query 'tasks[0].taskArn' --output text)
echo "Migration task: $TASK"
aws ecs wait tasks-stopped --region "$REGION" --cluster "$CLUSTER" --tasks "$TASK"
# shellcheck disable=SC2016 # backticks are JMESPath literals, not command substitution
CODE=$(aws ecs describe-tasks --region "$REGION" --cluster "$CLUSTER" --tasks "$TASK" \
  --query 'tasks[0].containers[?name==`migrate`].exitCode | [0]' --output text)
aws logs get-log-events --region "$REGION" --log-group-name "/leadpilot/$ENV/migrate" \
  --log-stream-name "migrate/migrate/${TASK##*/}" --query 'events[].message' --output text 2>/dev/null | tr '\t' '\n' | tail -40 || true
echo "::endgroup::"
if [ "$CODE" != "0" ]; then
  echo "::error::Migration failed (exit code $CODE). No service was changed."
  exit 1
fi

echo "::group::Services"
for s in "${SERVICES[@]}"; do
  TD=$(new_revision "$CLUSTER-$s" "$s" "$(image_for "$s")")
  aws ecs update-service --region "$REGION" --cluster "$CLUSTER" --service "$s" --task-definition "$TD" \
    --query 'service.serviceName' --output text
done
echo "::endgroup::"

echo "Waiting for services to become stable (rolls back on failed health checks)"
aws ecs wait services-stable --region "$REGION" --cluster "$CLUSTER" --services "${SERVICES[@]}"
echo "Deployed $TAG to $ENV"
