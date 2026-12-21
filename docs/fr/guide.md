# Guide de démarrage

Ce guide reprend l'essentiel en français. La documentation complète est en anglais, voir [les liens en fin de page](#pour-aller-plus-loin).

Egide protège les API Node.js écrites avec Express 5. Chaque route déclare les données qu'elle accepte et qui peut l'appeler. Une route qui oublie de le faire empêche l'application de démarrer.

Vous allez construire une petite API de notes où chacun ne lit que les siennes. Comptez une dizaine de minutes. Il faut Node.js 24 ou plus récent, qui exécute directement les fichiers TypeScript.

## 1. Installer

```sh
mkdir notes-api && cd notes-api
npm init -y && npm pkg set type=module
npm install express@5 zod@4 @egide-js/core @egide-js/express
npm install --save-dev @types/express@5 @types/node
```

## 2. Écrire le serveur

Enregistrez ce code dans `server.ts` :

```ts
import { randomUUID } from "node:crypto";
import { MemoryStore, notFound, reply } from "@egide-js/core";
import { createEgide } from "@egide-js/express";
import express from "express";
import { z } from "zod";

interface User {
  id: string;
}

// Stand-ins for your own sessions and database.
const users = new Map<string, User>([
  ["alice-token", { id: "alice" }],
  ["bob-token", { id: "bob" }],
]);
const notes = new Map([["1", { owner: "alice", text: "Buy milk" }]]);

const egide = createEgide<User>({
  mode: "enforce",
  store: new MemoryStore(),
  hashKey: process.env.EGIDE_HASH_KEY ?? "",
  trustProxy: false,
  ipLimit: { max: 300, per: "1m" },
  identify: (req) => users.get(req.get("authorization")?.replace("Bearer ", "") ?? "") ?? null,
  allowUnguarded: ["GET /health"],
});

const guard = egide.guard({ prefix: "/notes" });

guard.get(
  "/:id",
  {
    who: ({ user, input }) => notes.get(input.params.id)?.owner === user.id,
  },
  ({ input }) => notes.get(input.params.id) ?? notFound(),
);

guard.post(
  "/",
  {
    input: { body: z.strictObject({ text: z.string().max(500) }) },
    who: "identified",
    limit: { max: 5, per: "1m" },
  },
  ({ user, input }) => {
    const id = randomUUID();
    notes.set(id, { owner: user.id, text: input.body.text });
    return reply({ status: 201, body: { id } });
  },
);

const app = express();
app.get("/health", (_req, res) => {
  res.send("ok");
});
egide.install(app); // last, after every route and middleware
app.listen(Number(process.env.PORT ?? "3000"));
```

Chaque route comporte trois parties :

1. **`input`** : un schéma Zod pour la query string et le corps, et pour le chemin quand ses paramètres doivent être plus qu'une chaîne, par exemple `z.uuid()`. Un champ non déclaré est refusé. Sans schéma, chaque paramètre du chemin, comme `id` dans `/:id`, est une chaîne.
2. **`who`** : qui peut appeler la route. Le handler ne s'exécute que si `who` renvoie exactement `true`. Cette règle est obligatoire ; écrivez `"identified"` pour l'ouvrir à tout utilisateur identifié, quelle que soit la ressource, ou `"public"` pour l'ouvrir à tous.
3. **Le handler** : il reçoit les données validées (`input`) et l'utilisateur (`user`), et renvoie la réponse.

## 3. Lancer

```sh
export EGIDE_HASH_KEY=$(openssl rand -hex 32)
node server.ts
```

Cette clé sert à hacher les identifiants des utilisateurs et les adresses IP avant de les stocker ou de les journaliser. Gardez-la secrète, et gardez la même d'un redémarrage à l'autre.

## 4. Essayer

Dans un autre terminal :

```sh
# Alice lit sa note : 200
curl -i -H "Authorization: Bearer alice-token" http://localhost:3000/notes/1

# Bob essaie de la lire : 404, comme pour une note qui n'existe pas
curl -i -H "Authorization: Bearer bob-token" http://localhost:3000/notes/1

# Sans jeton : 401
curl -i http://localhost:3000/notes/1

# Avec un champ non déclaré : 400
curl -i -H "Authorization: Bearer alice-token" -H "Content-Type: application/json" \
  -d '{"text": "Appeler Bob", "isAdmin": true}' http://localhost:3000/notes
```

Le serveur affiche une ligne JSON pour la tentative de Bob (`access.denied`) et une pour le champ non déclaré (`input.invalid`).

Ajoutez maintenant une route sans Egide, juste avant `egide.install(app)`, puis relancez :

```ts ignore
app.get("/debug", (_req, res) => res.json([...notes]));
```

Le serveur refuse de démarrer et l'erreur cite `GET /debug`. Le plugin ESLint signale la même chose dans l'éditeur, voir [son README](../../packages/eslint-plugin/README.md).

## Ce que voit le client

| Situation | Réponse |
| --- | --- |
| Trop de requêtes | 429, avec `Retry-After` |
| Appel anonyme sur une route privée | 401 |
| Données invalides ou non déclarées | 400 |
| Accès refusé par `who` | 404, identique à celui d'une route inconnue |
| Erreur dans votre code | 500, sans détail, sauf si [`mapError`](../configuration.md#errors-from-your-own-code) (en anglais) la convertit |

## Avant la production

- **`trustProxy`** : laissez `false` si les clients se connectent directement à Node.js. Derrière un reverse proxy, mettez `1`, à deux conditions : le proxy ajoute l'adresse du client à `X-Forwarded-For` (nginx ne le fait pas par défaut), et Node.js n'est joignable que par ce proxy. Sinon, un client peut choisir son adresse IP et échapper aux limites. Voir [Configuration](../configuration.md#trustproxy).
- **`mode: "observe"`** : les dépassements des limites de débit sont journalisés sans être bloqués, le temps de régler ces limites sur du trafic réel. Les règles d'accès, elles, s'appliquent toujours. Pensez à repasser en `"enforce"`.
- **Plusieurs processus** : `MemoryStore` compte dans la mémoire d'un seul processus. Avec quatre processus, une limite de 5 laisse passer jusqu'à 20 requêtes.
- **Réponses** : Egide envoie tel quel ce que renvoie le handler. Choisissez les champs à renvoyer, surtout s'ils viennent d'une base de données.
- **Authentification** : elle reste à votre charge, dans `identify`.

## Dans une application existante

- Passez les routes dans un guard un groupe à la fois. `install()` refuse les autres tant que vous ne les listez pas dans `allowUnguarded` ou ne les marquez pas avec `egide.unguarded()`, voir [Routes outside Egide](../../packages/express/README.md#routes-outside-egide) (en anglais).
- Remplacez un `express.json()` global par un `express.json()` sur chaque route qui en a encore besoin. Egide lit lui-même les corps JSON, et `install()` refuse un parseur qui passe avant une route protégée.
- Retirez votre handler 404 final. Monté avant `install()`, il répondrait à la place des routes protégées, et Egide ajoute le sien.
- Montez `cors()`, `helmet()` et les autres middlewares avant `install()`. Sans `cors()`, les requêtes OPTIONS des navigateurs reçoivent la même 404 qu'une route inconnue.
- Commencez en [`mode: "observe"`](../observe-mode.md) pour choisir vos limites de débit.

## Pour aller plus loin

En anglais :

- [Configuration](../configuration.md) : options, règles, réponses et événements
- [Mode observe](../observe-mode.md)
- [Limites connues](../limits.md), à lire avant la mise en production
- [API bancaire](../../examples/bank-api) : un exemple plus complet, avec des tests qui l'attaquent
