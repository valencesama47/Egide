---
"@egide-js/core": minor
"@egide-js/express": minor
---

Path parameters no longer need a `params` schema. Without one, each parameter is a string typed from the path, such as `input.params.id` for `"/:id"`; a `params` schema is still the way to ask for more than a string. A literal prefix, as in `guard({ prefix: "/groups/:groupId" })`, types `groupId` too. A `Guard<User>` annotation types only the parameters of each path, although those of the prefix are still there at run time: write `Guard<User, "/groups/:groupId">` to keep them. With explicit type arguments, such as `get<undefined, undefined, typeof body>`, the parameters are typed `Record<string, string>`.

For adapters and type annotations: `Guard` and `GuardMethod` take the prefix as a second type parameter, `GuardMethod` takes the path type after the schemas, and `InferInput` takes the parameter names as a fourth type parameter. All have defaults, so existing annotations keep compiling. The new `ParamNames` and `RouteParamNames` types give the parameter names of a path and of a route.
