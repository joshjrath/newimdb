#!/usr/bin/env bash
# Re-runs every Sprint 05 DATA rehearsal on ISOLATED COPIES of the fictional fixtures and writes the
# reports to docs/sprint05/verification/. Never touches a live library.
#   S=<scratch root with s01/s03/s04 fixtures> W=<new work folder> scripts/rehearse/run-all.sh
# Needs: worktrees of sprint01..04-complete at $W/wt-<tag> (with node_modules), and `next build`.
set -u
: "${S:?scratch root}" "${W:?work folder}"
cd "$(dirname "$0")/../.."
V=docs/sprint05/verification
export NODE_NO_WARNINGS=1
fail=0
run() { echo "== $*"; "$@" > /dev/null 2>&1 || { echo "   FAILED"; fail=1; }; }
M=$W/mig R=$W/rst L=$W/logical
rm -rf "$M" "$R" "$L" "$W/interrupt" "$W/interrupt24" "$W/demo"
run node scripts/rehearse/migrate.ts --in $S/s01/baseline/watch.db --work $M/v24-direct --out $V/migration-v24-direct.txt --label "v24 → v35 direct (Sprint 01 baseline, fictional)" --scratch $S
run node scripts/rehearse/migrate.ts --in $S/s01/baseline/watch.db --work $M/v24-step --out $V/migration-v24-stepped.txt --label "v24 stepped through every sprint's final code" --code $W/wt-sprint01-complete --code $W/wt-sprint02-complete --code $W/wt-sprint03-complete --code $W/wt-sprint04-complete --scratch $S
run node scripts/rehearse/compare-dbs.ts $M/v24-direct/watch.db $M/v24-step/watch.db --out $V/migration-direct-vs-stepped.txt --scratch $S
run node scripts/rehearse/migrate.ts --in $S/s03/final/via27/watch.db --work $M/v29 --out $V/migration-v29.txt --label "v29 → v35 (Sprint 03 final, with uploads)" --scratch $S
run node scripts/rehearse/migrate.ts --in $S/s04/final-shots/s04/watch.db --work $M/v33 --out $V/migration-v33.txt --label "v33 → v35 (Sprint 04 demo)" --scratch $S
run node scripts/rehearse/migrate.ts --in $S/s04/rehearse-large/src/watch.db --work $M/v33-large --out $V/migration-v33-large.txt --label "v33 → v35 large library (6,002 titles, synthetic)" --scratch $S
run node scripts/rehearse/interrupt.ts --in $S/s04/final-shots/s04/watch.db --large $S/s04/rehearse-large/src/watch.db --work $W/interrupt --out $V/migration-interrupted.txt --scratch $S
run node scripts/rehearse/interrupt.ts --in $S/s01/baseline/watch.db --work $W/interrupt24 --out $V/migration-interrupted-v24.txt --scratch $S
SEED_FROM=$S/s04/final-shots/s04/watch.db SEED_DB=$W/demo/watch.db SEED_CONFIRM_FICTIONAL=1 SEED_S05=1 run npx vitest run -c vitest.seed.config.ts scripts/demo/sprint05.seed.ts
node scripts/demo/sprint05.check.ts $W/demo/watch.db 2>&1 | sed "s#$S#<scratch>#g" > $V/demo-sprint05-check.txt || fail=1
run node scripts/rehearse/restore.ts --in $W/demo/watch.db --work $R/demo --out $V/restore-full-v35-demo-uploads.txt --label "v35 Sprint 05 demo with uploaded artwork and attachments" --scratch $S
run node scripts/rehearse/restore.ts --in $S/s04/final-shots/s04/watch.db --work $R/rollback --out $V/restore-rollback-v33.txt --label "rollback drill: v33 backup → migrate → restore → Sprint 04 code" --rollback-code $W/wt-sprint04-complete --scratch $S
run node scripts/rehearse/restore.ts --in $M/v33-large/watch.db --work $R/large --out $V/restore-full-large-v35.txt --label "large library (6,002 titles) at v35" --scratch $S
for x in "demo:$W/demo/watch.db:restore-logical-v35-demo" "large:$M/v33-large/watch.db:restore-logical-large-v35" "v29:$M/v29/watch.db:restore-logical-v29-migrated"; do
  IFS=: read -r n in out <<< "$x"
  REHEARSE_IN=$in REHEARSE_WORK=$L/$n REHEARSE_OUT=$PWD/$V/$out.txt REHEARSE_SCRATCH=$S run npx vitest run -c vitest.rehearse.config.ts scripts/rehearse/logical.rehearse.ts
done
run node scripts/rehearse/serve.ts --data $R/demo/restored-1 --port 3260 --out $V/restore-ui-access-v35-demo.txt --scratch $S --profile-token fictional-demo-profile-link-starfall-tides1
run node scripts/rehearse/serve.ts --data $L/demo/restored --port 3261 --out $V/restore-ui-access-v35-demo-logical.txt --scratch $S --profile-token fictional-demo-profile-link-starfall-tides1
exit $fail
