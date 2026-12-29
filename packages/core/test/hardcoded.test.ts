/** Hard-coded credentials in code: a quoted literal given to a password-like name is reported and not stored; look-alikes are left alone. */
import { describe, expect, it } from "vitest";
import { analyzeSourceTree } from "../src/analyze/source";
import { redactHardcoded } from "../src/util/hardcoded";
import { redactForStorage } from "../src/util/redact";

const MARK = "[REDACTED:hard-coded-secret]";
const PW = "Tr0ub4dor&3x"; // a well-known made-up password (xkcd 936), not a credential

/** path, code with § where the credential stands */
const LEAKS: [string, string][] = [
  ["db.js", `const dbPassword = "§";`],
  ["db.ts", `const dbPassword: string = '§';`],
  ["db.ts", `export const config = { user: "app", password: '§', port: 5432 };`],
  ["db.min.js", `var a={host:"db",password:"§"},b=a.password===c?"yes":"no";`],
  ["db.js", `this.options["client_secret"] = \`§\`;`],
  ["db.ts", `const password = process.env.DB_PASSWORD || "§";`],
  ["form.jsx", `el("label",null,"Password:"),login({password:"§"})`],
  ["App.vue", `<script>const apiKey = "§"</script>`],
  ["settings.py", `DATABASES = {"default": {"USER": "app", "PASSWORD": "§"}}`],
  ["client.py", `conn = connect(host="db", user="app", password="§")`],
  ["client.py", `SECRET_KEY: str = r'§'`],
  ["Db.java", `private static final String DB_PASSWORD = "§";`],
  ["Db.java", `props.put("password", "§");`],
  ["Db.kt", `val clientSecret: String = "§"`],
  ["Db.kt", `connect(user = "app", password = "§")`],
  ["main.go", `dbPassword := "§"`],
  ["main.go", `cfg := Config{User: "app", Password: "§"}`],
  ["main.go", `const apiKey string = "§"`],
  ["Db.cs", `var o = new Options { User = "app", Password = @"§" };`],
  ["Db.cs", `public string ApiKey { get; set; } = "§";`],
  ["db.php", `$dbPassword = '§';`],
  ["db.php", `return ['host' => 'db', 'password' => '§'];`],
  ["wp-config.php", `define( 'DB_PASSWORD', '§' );`],
  ["main.tf", `  password = "§"`],
];

describe("hard-coded credentials", () => {
  it.each(LEAKS)("%s: %s", (path, code) => {
    const r = redactForStorage(path, code.replace("§", PW));
    expect(r).toEqual({ text: code.replace("§", MARK), kinds: ["hard-coded-secret"] });
    expect(redactForStorage(path, r.text)).toEqual({ text: r.text, kinds: [] }); // and it is not found a second time
  });

  it.each(["realvalue123", "12345678", "hunter2hunter2", "mysecretpassword", "correct-horse-battery-staple", "Pa$$w0rd2024", "p@ss word1x9", "password!", "password123", "!@#%^&*()", "it\\\"s-9-lives", "xkqjzvbnwp", "/K7MDENGbPxRfiCY9", ".aB3dE9fG2", "f3a9c1e07b52d846", "$2b$10$N9qo8uLOickgx2ZM"])("reports the value %s", (value) => {
    expect(redactHardcoded("a.js", `x = { password: "${value}" }`)).toEqual({ text: `x = { password: "${MARK}" }`, found: true });
  });

  it.each([
    ["a.js", `let token = next(); const password = readPassword("Password for the database"); if (password === "Tr0ub4dor&3x") ok();`],
    ["a.ts", `const s = { password: z.string().min(8), apiKey: process.env.API_KEY, secret: \`\${prefix}-\${id}\` };`],
    ["a.ts", `const PASSWORD = "password", CLIENT_SECRET = "client_secret", ACCESS_KEY = "accessKey", PASSWORD_REQUIRED = "PASSWORD_REQUIRED", S3_SECRET = "s3-secret";`],
    ["a.ts", `const names = { password: "changeme", secret: "change-me-please", apiKey: "your-api-key", api_key: "YOUR_API_KEY", clientSecret: "<client secret>", pwd: "xxxxxxxx", passwd: "********" };`],
    ["a.ts", `const more = { password: "test-password-1", secret: "example-9f8e7d", apiKey: "dummy_key_123", accessKey: "process.env.KEY", privateKey: "\${PRIVATE_KEY}", authToken: "{{ token }}" };`],
    ["a.tsx", `const labels = { password: "Enter your password", apiKey: "API key (optional)", passwordHint: "At least 8 characters" };`],
    ["a.tsx", `const ui = { password: "form-control", passwordInput: "#login-password", secret: ".secret-field", passwordRow: "input[type=password]", passwordIcon: "eye-closed" };`],
    ["a.tsx", `const i18n = { password: "login.form.password", passwordError: "errors.password.tooShort.message", apiKeyHeader: "X-Api-Key", passwordUrl: "/account/reset-password", secretDocs: "https://docs.site.dev/secrets/v2" };`],
    ["a.ts", `const types = { secret: "SecretString", password: "PasswordInput" }; const passwordRule = "^(?=.*[A-Z])(?=.*[0-9]).{8,}$";`],
    ["a.js", `h("dt",null,"Client_secret:"),t?React.createElement("b",null,x):null,"password:"+encodeURIComponent(p)+"&x="`],
    ["a.js", `verify(password, "Tr0ub4dor&3x"); const columns = ["password", "col9x-hash"];`],
    ["a.js", `passwords: ["/etc/passwd"], files = { "/etc/passwd": "root:x:0:0" }`],
    ["a.py", `password = os.environ["DB_PASSWORD"]\napi_key = os.getenv("API_KEY")\nauth = f"{self.username}:{self.password}"\nsecret = getpass("Secret: ")\npassword = "elephants"\n`],
    ["a.py", `credentials = f"{user}:{password}"; password=f"{self.user}:{self.name}"`],
    ["A.java", `private String password; String apiKey = System.getenv("API_KEY"); @Value("\${db.password}") String dbPassword; map.put("password", "password");`],
    ["a.go", `password := os.Getenv("DB_PASSWORD")\nflag.StringVar(&password, "password", "", "the database password")\n`],
    ["A.cs", `public string Password { get; set; } var apiKey = config["ApiKey"]; const string SecretName = "S3_SECRET_KEY";`],
    ["a.php", `$password = $_POST['password']; $secret = getenv('APP_SECRET'); $rules = ['password' => 'required']; $x = ['secret' => '$secret_value'];`],
  ])("leaves %s alone: %s", (path, code) => {
    expect(redactForStorage(path, code)).toEqual({ text: code, kinds: [] });
  });

  it("reads code files only: in prose and unnamed text a quoted word after “password” is not a finding", () => {
    for (const p of ["README.md", "notes.txt", ""]) expect(redactForStorage(p, `password = "${PW}"`)).toEqual({ text: `password = "${PW}"`, kinds: [] });
  });

  it("reports the file, and keeps the value out of the stored copy", async () => {
    const r = await analyzeSourceTree([{ path: "src/db.ts", data: new TextEncoder().encode(`export const dbPassword = "${PW}";\n`) }, { path: "src/ok.ts", data: new TextEncoder().encode("const token = next();\n") }]);
    expect(r.secretFiles).toEqual([{ path: "src/db.ts", kinds: ["hard-coded-secret"] }]);
    expect(r.files[0]).toMatchObject({ content: `export const dbPassword = "${MARK}";\n`, redacted: ["hard-coded-secret"] });
    expect(JSON.stringify(r)).not.toContain(PW);
  });

  it("a key with a known format keeps its exact name", () => {
    const key = `AKIA${"IOSFODNN7EXAMPL2"}`;
    expect(redactForStorage("a.js", `const accessKey = "${key}";`)).toEqual({ text: `const accessKey = "[REDACTED:aws-access-key]";`, kinds: ["aws-access-key"] });
  });

  it("stays fast on text made to be slow", () => {
    const n = 1_400_000, t0 = performance.now();
    for (const s of ["password", `password="`, `password='password=\``, `password: `, `password${" ".repeat(19)}`, `secret-`, `pwd:"\\`, `pwd{a;`, `pwd="a `]) redactHardcoded("a.js", s.repeat(n / s.length));
    redactHardcoded("a.js", `password="${"a-".repeat(n / 2)}"`);
    expect(performance.now() - t0).toBeLessThan(5_000);
  });
});
