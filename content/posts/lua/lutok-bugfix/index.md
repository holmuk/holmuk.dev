+++
title = "When a Lua error skips your C++ destructor"
date = 2026-12-14T00:00:00+03:00
draft = false
slug = "lutok-skips-destructor-bugfix"
tags = ["lua"]
summary = "While tracking down memory leaks, I noticed something odd. The program caught an error and continued as usual, but the cleanup code never ran."
+++

Embedding Lua in a C++ application lets users extend it with scripts. These scripts can call back into C++ code.

[Lutok][lutok], a C++ wrapper around Lua, translates Lua errors into C++ exceptions. If Lua raises an error during a callback, the destructors of local objects in that callback should run as the stack unwinds.

## Following a leak

In November 2026, while working on memory safety improvements in [ATF][atf] and [Kyua][kyua], I started looking for memory leaks in Lutok. LeakSanitizer made them relatively easy to track down and fix. But what about code paths the tests never reached?

Error handling seemed like a good place to look. I explored six possible failure scenarios with Codex. Most involved memory allocation failures. One scenario, however, required nothing more than a Lua error while Lutok's `open_string()` method was loading the string library.

By default, Lua's C implementation uses `longjmp` to propagate errors. If the jump took control out of the C++ callback before Lutok could translate the error into an exception, it could skip a local object's destructor. Skipping a local object's non-trivial destructor this way is [undefined behavior under the C++ standard][csetjmp]. Any resources owned by the object could leak.

## The destructor that never ran

To verify this hypothesis, I wrote a test that invoked a C++ callback from Lua. The callback created a local `destruction_guard` before calling `open_string()`. The guard's destructor incremented a counter.

```cpp
int destroyed = 0;

struct destruction_guard {
    ~destruction_guard()
    {
        ++destroyed;
    }
};
```

To trigger an error, the Lua script rejected any attempt to create a new global variable.

```lua
setmetatable(_G, {
    __newindex = function() error("fatal") end
})
callback()
```

The test ran the script through Lutok's wrapper around [lua_pcall()][lua-pcall]. When `open_string()` tried to register the `string` library, Lua raised the expected error. The protected call caught it, but the test failed.

```console
$ kyua test lua_error_test
lua_error_test:open_string__error  ->  failed: Line 34: 1 != destroyed (1 != 0)  [0.001s]
```

The counter remained at zero instead of the expected one. The full test is available in [GitHub issue #78][issue].

The recovery point was outside the C++ callback. By the time Lutok could translate the error into a C++ exception, `longjmp` had already skipped the destructor.

The fix was to introduce a second protected call inside `open_string()`. This allowed Lutok to translate the error into a C++ exception while the local object was still in scope.

{{< diagram-comparison >}}
```mermaid {caption="Before"}
---
config:
  flowchart:
    nodeSpacing: 20
    rankSpacing: 20
    padding: 8
  themeVariables:
    fontSize: "14px"
---
flowchart TD
    accTitle: Before the fix
    accDescr: The Lua error jumps past the C++ callback to the outer protected call, skipping the destructor.
    outer["lua_pcall()"] --> callback["C++ callback<br/>Local object created"]
    callback --> open["open_string()"]
    open --> failure["Lua error"]
    failure -.->|longjmp| outer

    style outer stroke:#16a34a,stroke-width:3px
    style callback stroke:#ef4444,stroke-width:3px
```

```mermaid {caption="After"}
---
config:
  flowchart:
    nodeSpacing: 20
    rankSpacing: 20
    padding: 8
  themeVariables:
    fontSize: "14px"
---
flowchart TD
    accTitle: After the fix
    accDescr: The inner protected call catches the Lua error. Lutok throws a C++ exception, and the local object's destructor runs as the callback exits.
    outer["lua_pcall()"] --> callback["C++ callback<br/>Local object created"]
    callback --> open["open_string()"]
    open --> inner["lua_pcall()"]
    inner --> failure["Lua error"]
    failure -.->|longjmp| inner
    inner -.->|Error code| open
    open -.->|C++ exception| callback

    style inner stroke:#16a34a,stroke-width:3px
    style callback stroke:#16a34a,stroke-width:3px
```
{{< /diagram-comparison >}}

I reran the test. Lua raised the same error, but this time the counter reached one.

## A thirteen-year-old regression

Lutok had already solved this problem in 2011.

That January, while developing Kyua, Julio Merino (`jmmv`) wrote two blog posts about [Lua's error handling][lua-errors] and [Kyua's approach][kyua-approach]. He wrapped unsafe Lua operations in `lua_pcall()` and translated errors into C++ exceptions. In September, the wrapper became Lutok. The original implementation already protected both `open_string()` and `open_table()` ([commit `34140e9`][lutok-initial]).

The regression appeared in June 2013, when Lutok added support for Lua 5.2 ([commit `91d2e6a`][lua52-support]). The Lua 5.1 code path kept its protected call, while the new implementation called [`luaL_requiref()`][requiref] directly.

More than thirteen years later, on November 29, 2026, [PR #84][fix] was merged.

[atf]: https://github.com/freebsd/atf
[lutok]: https://github.com/freebsd/lutok
[kyua]: https://github.com/freebsd/kyua
[csetjmp]: https://en.cppreference.com/cpp/utility/program/longjmp
[lua-pcall]: https://www.lua.org/manual/5.4/manual.html#lua_pcall
[requiref]: https://www.lua.org/manual/5.4/manual.html#luaL_requiref
[issue]: https://github.com/freebsd/lutok/issues/78
[fix]: https://github.com/freebsd/lutok/pull/84
[lua-errors]: https://jmmv.dev/2011/01/error-handling-in-lua.html
[kyua-approach]: https://jmmv.dev/2011/01/error-handling-in-lua-kyua-approach.html
[lutok-initial]: https://github.com/freebsd/lutok/commit/34140e960d30833772976464f46d84692c4aff8d
[lua52-support]: https://github.com/freebsd/lutok/commit/91d2e6a07593d51c10939f5b991098ea9f476491
