;; OmniForge Binary Lab test fixture (written for this repository; public domain / CC0). Built to module.wasm (with a
;; "name" section) by ../build.mjs using the wabt npm package.
(module
  (type $log_t (func (param i32 i32)))
  (import "env" "log" (func $log (type $log_t)))
  (import "env" "memory" (memory 1))
  (global $counter (mut i32) (i32.const 0))
  (data (i32.const 16) "OmniForge wasm fixture\00")
  (func $answer (export "answer") (result i32)
    i32.const 42)
  (func $add (export "add") (param $a i32) (param $b i32) (result i32)
    local.get $a
    local.get $b
    i32.add)
  (func $fact (export "fact") (param $n i32) (result i32)
    local.get $n
    i32.const 2
    i32.lt_s
    if (result i32)
      i32.const 1
    else
      local.get $n
      local.get $n
      i32.const 1
      i32.sub
      call $fact
      i32.mul
    end)
  (func $greet (export "greet")
    i32.const 16
    i32.const 22
    call $log
    global.get $counter
    call $answer
    i32.add
    global.set $counter)
  (table 1 funcref)
  (elem (i32.const 0) $answer)
)
