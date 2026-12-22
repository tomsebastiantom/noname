-- D16 explicit contract step: additive column; default false keeps every existing release non-contract.
ALTER TABLE "releases" ADD COLUMN "contract_release" boolean DEFAULT false NOT NULL;
