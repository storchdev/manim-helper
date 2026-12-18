import tseslint from "typescript-eslint";

export default tseslint.config(
	{ ignores: ["dist/**", "out/**", "sample/**"] },
	{
		files: ["src/**/*.ts"],
		extends: [tseslint.configs.recommended],
		rules: {
			curly: "warn",
			eqeqeq: "warn",
			"no-throw-literal": "warn",
			semi: "warn",
			"@typescript-eslint/no-non-null-assertion": "off",
		},
	},
);
