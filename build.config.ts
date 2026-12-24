export const buildConfig = {
  "steps": [
    {
      "type": "bun",
      "target": "linux-x64",
      "toolchain": "1.4.5",
      "entry": "index.ts",
      "inputs": [
        "activity.ts",
        "approval.ts",
        "budget.ts",
        "bun.lock",
        "facts.ts",
        "index.ts",
        "lifecycle.ts",
        "notify.ts",
        "package.json",
        "registry.ts",
        "settings-form.ts",
        "store.ts"
      ],
      "outputs": ["index.ts"]
    },
    {
      "type": "bun",
      "target": "linux-x64",
      "toolchain": "1.4.5",
      "entry": "test.ts",
      "inputs": [
        "approval.ts",
        "budget.ts",
        "bun.lock",
        "lifecycle.ts",
        "notify.ts",
        "package.json",
        "registry.ts",
        "settings-form.ts",
        "store.ts",
        "test-directory.ts",
        "test-storage.ts",
        "test.ts"
      ],
      "outputs": ["test.ts"]
    },
    {
      "type": "bun",
      "target": "linux-x64",
      "toolchain": "1.4.5",
      "entry": "format-test.ts",
      "inputs": [
        "approval.ts",
        "budget.ts",
        "bun.lock",
        "format-migration.ts",
        "format-test.ts",
        "lifecycle.ts",
        "notify.ts",
        "package.json",
        "registry.ts",
        "settings-form.ts",
        "store.ts",
        "test-directory.ts",
        "test-storage.ts"
      ],
      "outputs": ["format-test.ts"]
    },
    {
      "type": "bun",
      "target": "linux-x64",
      "toolchain": "1.4.5",
      "entry": "migrate.ts",
      "inputs": [
        "bun.lock",
        "format-migration.ts",
        "migrate.ts",
        "package.json"
      ],
      "outputs": ["migrate.ts"]
    }
  ]
};
