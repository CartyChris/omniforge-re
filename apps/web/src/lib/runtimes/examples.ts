/** Starter programs per language: a hello world and something that shows the language off. */
export interface Example { name: string; files: Record<string, string>; entry?: string; stdin?: string; args?: string }

const E: Record<string, Example[]> = {
  python: [
    { name: "Hello", files: { "main.py": 'import sys, platform\nname = input("Your name? ") or "world"\nprint(f"Hello, {name}! Python {platform.python_version()} on {sys.platform}")\nprint("sum(range(10)) =", sum(range(10)))\n' }, stdin: "Ada\n" },
    { name: "NumPy + plot", files: { "main.py": 'import numpy as np\nimport matplotlib.pyplot as plt\n\nx = np.linspace(0, 4 * np.pi, 400)\nprint("mean of sin^2:", round(float(np.mean(np.sin(x) ** 2)), 4))\nA = np.array([[2, 1], [1, 3]])\nprint("eigenvalues:", np.linalg.eigvals(A))\nplt.plot(x, np.sin(x), label="sin")\nplt.plot(x, np.cos(x), label="cos")\nplt.legend(); plt.title("NumPy in your browser")\nplt.show()\n' } },
    { name: "Multi-file + traceback", files: { "main.py": "from geometry import area\n\nfor r in [1, 2, 0]:\n    print(r, area(r))\n", "geometry.py": "import math\n\ndef area(r):\n    if r <= 0:\n        raise ValueError(f'radius must be positive, got {r}')\n    return round(math.pi * r * r, 3)\n" } },
  ],
  javascript: [
    { name: "Hello", files: { "main.js": 'const name = prompt() ?? "world";\nconsole.log(`Hello, ${name}!`, { args: process.argv.slice(2) });\nconsole.log([1, 2, 3].map((n) => n * n));\n' }, stdin: "Ada\n", args: "--fast" },
    { name: "npm import (esm.sh)", files: { "main.js": 'import { chunk, sum } from "lodash-es";\nconst rows = chunk([1, 2, 3, 4, 5, 6, 7], 3);\nconsole.log(rows, "total", sum(rows.flat()));\n' } },
  ],
  typescript: [
    { name: "Hello", files: { "main.ts": 'interface User { name: string; langs: string[] }\nconst u: User = { name: "Ada", langs: ["ts", "py"] };\nconst greet = (x: User): string => `Hello ${x.name}, you know ${x.langs.length} languages`;\nconsole.log(greet(u));\n' } },
    { name: "Modules + async", files: { "main.ts": 'import { fib } from "./math";\n\nconst wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));\nfor (const n of [10, 20, 30]) {\n  await wait(10);\n  console.log(`fib(${n}) = ${fib(n)}`);\n}\n', "math.ts": "export function fib(n: number): number {\n  let [a, b] = [0, 1];\n  for (let i = 0; i < n; i++) [a, b] = [b, a + b];\n  return a;\n}\n" } },
  ],
  jsx: [
    { name: "Counter", files: { "App.tsx": 'import { useState } from "react";\n\nexport default function App() {\n  const [n, setN] = useState(0);\n  return (\n    <div style={{ fontFamily: "system-ui" }}>\n      <h1>Hello from React</h1>\n      <button onClick={() => setN(n + 1)}>Clicked {n} times</button>\n    </div>\n  );\n}\n' } },
    { name: "Todo list", files: { "App.tsx": 'import { useState } from "react";\nimport { Item } from "./Item";\n\nexport default function App() {\n  const [items, setItems] = useState(["Write code", "Run it"]);\n  const [text, setText] = useState("");\n  return (\n    <main>\n      <h2>Todos ({items.length})</h2>\n      <form onSubmit={(e) => { e.preventDefault(); if (text) setItems([...items, text]); setText(""); }}>\n        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Add a todo" />\n      </form>\n      <ul>{items.map((t, i) => <Item key={i} text={t} />)}</ul>\n    </main>\n  );\n}\n', "Item.tsx": "export function Item({ text }: { text: string }) {\n  return <li>{text}</li>;\n}\n" } },
  ],
  sql: [
    { name: "Query", files: { "main.sql": "CREATE TABLE langs(name TEXT, year INT, typed INT);\nINSERT INTO langs VALUES ('Python',1991,0),('Rust',2015,1),('Go',2009,1),('Lua',1993,0);\nSELECT name, year FROM langs WHERE typed = 1 ORDER BY year;\nSELECT count(*) AS n, min(year) AS oldest FROM langs;\n" } },
    { name: "Schema + window functions", files: { "schema.sql": "CREATE TABLE sales(region TEXT, month INT, amount REAL);\nINSERT INTO sales VALUES ('EU',1,100),('EU',2,150),('US',1,90),('US',2,210),('EU',3,120);\n", "main.sql": "SELECT region, month, amount,\n  sum(amount) OVER (PARTITION BY region ORDER BY month) AS running\nFROM sales ORDER BY region, month;\n" } },
  ],
  lua: [
    { name: "Hello", files: { "main.lua": 'print("Hello from " .. _VERSION)\nlocal t = {}\nfor i = 1, 5 do t[#t + 1] = i * i end\nprint("squares: " .. table.concat(t, ", "))\n' } },
    { name: "Modules + coroutines", files: { "main.lua": 'local util = require("util")\nlocal gen = coroutine.wrap(function() for i = 1, 3 do coroutine.yield(util.double(i)) end end)\nfor _ = 1, 3 do print(gen()) end\n', "util.lua": "local M = {}\nfunction M.double(x) return x * 2 end\nreturn M\n" } },
  ],
  ruby: [
    { name: "Hello", files: { "main.rb": 'name = (gets || "world").strip\nputs "Hello, #{name}! Ruby #{RUBY_VERSION}"\nputs (1..5).map { |n| n * n }.sum\n' }, stdin: "Matz\n" },
    { name: "Classes + JSON", files: { "main.rb": "require 'json'\nrequire_relative 'shape'\n\nshapes = [Circle.new(1), Circle.new(2.5)]\nputs JSON.pretty_generate(shapes.map(&:to_h))\n", "shape.rb": "class Circle\n  def initialize(r) = @r = r\n  def area = (Math::PI * @r**2).round(2)\n  def to_h = { radius: @r, area: area }\nend\n" } },
  ],
  rust: [
    { name: "Hello", files: { "main.rs": 'fn main() {\n    println!("hi {}", 6 * 7);\n}\n' } },
    { name: "Traits", files: { "main.rs": 'trait Shape { fn area(&self) -> f64; fn name(&self) -> String; }\nstruct Circle(f64);\nstruct Rect(f64, f64);\nimpl Shape for Circle { fn area(&self) -> f64 { std::f64::consts::PI * self.0 * self.0 } fn name(&self) -> String { "circle".into() } }\nimpl Shape for Rect { fn area(&self) -> f64 { self.0 * self.1 } fn name(&self) -> String { "rect".into() } }\n\nfn main() {\n    let shapes: Vec<Box<dyn Shape>> = vec![Box::new(Circle(1.0)), Box::new(Rect(2.0, 3.0))];\n    for s in &shapes { println!("{:>6}: {:.2}", s.name(), s.area()); }\n    let total: f64 = shapes.iter().map(|s| s.area()).sum();\n    println!("total: {total:.2}");\n}\n' } },
  ],
  go: [
    { name: "Hello", files: { "main.go": 'package main\n\nimport "fmt"\n\nfunc main() {\n\tfmt.Println("Hello from Go")\n}\n' } },
    { name: "Goroutines", files: { "main.go": 'package main\n\nimport (\n\t"fmt"\n\t"sync"\n)\n\nfunc main() {\n\tresults := make([]int, 5)\n\tvar wg sync.WaitGroup\n\tfor i := range results {\n\t\twg.Add(1)\n\t\tgo func(i int) { defer wg.Done(); results[i] = i * i }(i)\n\t}\n\twg.Wait()\n\tch := make(chan int)\n\tgo func() { for _, r := range results { ch <- r }; close(ch) }()\n\tsum := 0\n\tfor v := range ch { sum += v }\n\tfmt.Println("squares:", results, "sum:", sum)\n}\n' } },
  ],
  c: [{ name: "Hello", files: { "main.c": '#include <stdio.h>\n\nint main(int argc, char **argv) {\n    printf("Hello from C, %d args\\n", argc - 1);\n    return 0;\n}\n' } }],
  cpp: [
    { name: "Hello", files: { "main.cpp": '#include <iostream>\n\nint main() {\n    std::cout << "Hello from C++" << std::endl;\n}\n' } },
    { name: "Templates + header", files: { "main.cpp": '#include <iostream>\n#include <vector>\n#include "stats.hpp"\n\nint main() {\n    std::vector<double> v{3, 1, 4, 1, 5, 9};\n    std::cout << "mean " << mean(v) << ", max " << maxOf(v) << "\\n";\n}\n', "stats.hpp": "#pragma once\n#include <algorithm>\n#include <numeric>\ntemplate <class C> double mean(const C& c) { return std::accumulate(c.begin(), c.end(), 0.0) / c.size(); }\ntemplate <class C> auto maxOf(const C& c) { return *std::max_element(c.begin(), c.end()); }\n" } },
  ],
  zig: [{ name: "Hello", files: { "main.zig": 'const std = @import("std");\n\npub fn main() void {\n    std.debug.print("Hello from Zig {d}\\n", .{6 * 7});\n}\n' } }],
  java: [{ name: "Hello", files: { "Main.java": 'import java.util.*;\n\npublic class Main {\n    record Point(int x, int y) {}\n    public static void main(String[] args) {\n        var pts = List.of(new Point(1, 2), new Point(3, 4));\n        System.out.println("Hello from Java " + Runtime.version().feature() + ": " + pts);\n    }\n}\n' } }],
  csharp: [{ name: "Hello", files: { "Program.cs": 'using System;\nusing System.Linq;\n\nvar evens = Enumerable.Range(1, 10).Where(n => n % 2 == 0);\nConsole.WriteLine($"Hello from C#: {string.Join(", ", evens)}");\n' } }],
  kotlin: [{ name: "Hello", files: { "main.kt": 'data class User(val name: String, val age: Int)\n\nfun main() {\n    val users = listOf(User("Ada", 36), User("Linus", 28))\n    println("Hello from Kotlin: ${users.maxBy { it.age }}")\n}\n' } }],
  swift: [{ name: "Hello", files: { "main.swift": 'struct Greeter { let name: String; func greet() -> String { "Hello, \\(name)!" } }\nprint(Greeter(name: "Swift").greet())\nprint([1, 2, 3].map { $0 * 2 })\n' } }],
  haskell: [{ name: "Hello", files: { "Main.hs": 'main :: IO ()\nmain = do\n  putStrLn "Hello from Haskell"\n  print (sum [x * x | x <- [1 .. 10], odd x])\n' } }],
  fsharp: [{ name: "Hello", files: { "Program.fs": 'let squares = [ for x in 1..5 -> x * x ]\nprintfn "Hello from F#: %A" squares\n' } }],
  ocaml: [{ name: "Hello", files: { "main.ml": 'let () = print_endline "Hello from OCaml";\n  List.iter (fun x -> Printf.printf "%d " (x * x)) [1; 2; 3]; print_newline ()\n' } }],
  scala: [{ name: "Hello", files: { "Main.scala": '@main def hello(): Unit =\n  println(s"Hello from Scala: ${(1 to 5).map(x => x * x).sum}")\n' } }],
  dart: [{ name: "Hello", files: { "main.dart": "void main() {\n  final xs = [1, 2, 3].map((x) => x * x);\n  print('Hello from Dart: $xs');\n}\n" } }],
  d: [{ name: "Hello", files: { "main.d": 'import std.stdio;\n\nvoid main() {\n    writeln("Hello from D");\n}\n' } }],
  crystal: [{ name: "Hello", files: { "main.cr": 'puts "Hello from Crystal #{Crystal::VERSION}"\n' } }],
  fortran: [{ name: "Hello", files: { "main.f90": "program hello\n  print *, 'Hello from Fortran', 6 * 7\nend program hello\n" } }],
  pascal: [{ name: "Hello", files: { "main.pas": "program Hello;\nbegin\n  writeln('Hello from Pascal');\nend.\n" } }],
  ada: [{ name: "Hello", files: { "example.adb": 'with Ada.Text_IO;\nprocedure Example is\nbegin\n   Ada.Text_IO.Put_Line ("Hello from Ada");\nend Example;\n' } }],
};

export const examplesFor = (lang: string): Example[] => E[lang] ?? [];
