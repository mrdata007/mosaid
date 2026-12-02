-- 1132: version 1 of the four documents (1130), DRAFT texts in French and Arabic, marked as such in their title and
-- first line ("Projet — à faire relire par un avocat"). They say what Mosaid does; they claim no certification and
-- no authority's approval. Ali's own texts replace them as version 2 (npm run publish-terms), never as an edit.
-- Who accepts: cgu and ai_data the owner (for the company); privacy and guidelines every person.

SELECT app.admin_publish_terms('cgu', 1, 'owner', true,
$fr$PROJET — Conditions générales d'utilisation de Mosaid$fr$,
$fr$> **Projet — à faire relire par un avocat.** Ce texte n'est pas encore définitif.

## 1. Objet

Mosaid est un logiciel de gestion pour les entreprises au Maroc (ventes, achats, stock, comptabilité, paie et autres modules). Ces conditions règlent l'utilisation de Mosaid par votre entreprise et par les personnes que vous y invitez.

## 2. Votre compte

- Vous êtes responsable des personnes que vous invitez et des droits que vous leur donnez.
- Chaque personne garde son code PIN pour elle. Ne le partagez pas.
- Prévenez-nous vite si un appareil est perdu ou volé : vous pouvez aussi le retirer vous-même dans Paramètres.

## 3. Vos données

- Les données saisies dans Mosaid appartiennent à votre entreprise.
- Nous les utilisons seulement pour faire fonctionner le service, le sauvegarder et vous aider quand vous le demandez.
- Vous pouvez demander une copie de vos données.

## 4. Ce que Mosaid ne fait pas à votre place

Mosaid aide à préparer les documents (factures, déclarations, fiches de paie). Vous restez responsable de ce que vous envoyez à l'administration, à vos clients et à vos salariés. Vérifiez avant d'envoyer.

## 5. Disponibilité

Nous faisons notre possible pour que Mosaid reste disponible et que vos données soient sauvegardées. Des coupures courtes peuvent arriver pour l'entretien.

## 6. Abonnement

L'essai, la formule et le prix sont ceux affichés dans Paramètres. Sans paiement après l'essai, le compte passe en lecture seule : vos données restent consultables.

## 7. Changements

Si ces conditions changent, une nouvelle version vous sera présentée dans Mosaid et il faudra l'accepter pour continuer.$fr$,
$ar$مشروع — الشروط العامة لاستخدام موسايد$ar$,
$ar$> **مشروع — يجب أن يراجعه محامٍ.** هذا النص ليس نهائياً بعد.

## 1. الموضوع

موسايد برنامج تسيير للمقاولات في المغرب (المبيعات، المشتريات، المخزون، المحاسبة، الأجور ووحدات أخرى). تنظم هذه الشروط استخدام موسايد من طرف مقاولتكم والأشخاص الذين تدعونهم إليه.

## 2. حسابكم

- أنتم مسؤولون عن الأشخاص الذين تدعونهم وعن الصلاحيات التي تمنحونها لهم.
- كل شخص يحتفظ برمزه السري (PIN) لنفسه. لا تشاركوه مع أحد.
- أخبرونا بسرعة إذا ضاع جهاز أو سُرق، ويمكنكم أيضاً سحبه بأنفسكم من الإعدادات.

## 3. بياناتكم

- البيانات المدخلة في موسايد ملك لمقاولتكم.
- نستعملها فقط لتشغيل الخدمة وحفظ نسخها الاحتياطية ومساعدتكم عندما تطلبون ذلك.
- يمكنكم طلب نسخة من بياناتكم.

## 4. ما لا يقوم به موسايد بدلاً منكم

يساعد موسايد على إعداد الوثائق (الفواتير، التصريحات، أوراق الأجور). تبقون مسؤولين عما ترسلونه إلى الإدارة وإلى زبنائكم وأجرائكم. تحققوا قبل الإرسال.

## 5. التوفر

نبذل جهدنا ليبقى موسايد متاحاً ولتُحفظ بياناتكم. قد تحدث انقطاعات قصيرة للصيانة.

## 6. الاشتراك

الفترة التجريبية والصيغة والثمن هي المعروضة في الإعدادات. بدون أداء بعد الفترة التجريبية، يصبح الحساب للقراءة فقط: تبقى بياناتكم قابلة للاطلاع.

## 7. التغييرات

إذا تغيرت هذه الشروط، ستُعرض عليكم نسخة جديدة داخل موسايد ويجب قبولها للمتابعة.$ar$);

SELECT app.admin_publish_terms('privacy', 1, 'member', true,
$fr$PROJET — Politique de confidentialité$fr$,
$fr$> **Projet — à faire relire par un avocat.** Ce texte n'est pas encore définitif.

## Qui est concerné

Toute personne qui utilise Mosaid dans votre entreprise : le propriétaire, les employés et les personnes invitées.

## Ce que Mosaid garde sur vous

- Votre nom, votre numéro de téléphone et votre rôle dans l'entreprise.
- Les appareils que vous utilisez pour vous connecter.
- Ce que vous faites dans Mosaid (qui a créé ou changé quoi, et quand), pour que l'entreprise puisse vérifier.
- Si vous êtes salarié : les informations de paie que votre employeur saisit.

## Pourquoi

Pour vous connecter en sécurité, faire fonctionner les modules de l'entreprise et garder une trace des changements importants.

## Qui peut voir

Seules les personnes de votre entreprise qui en ont le droit. Les informations de paie sont réservées aux personnes autorisées par l'entreprise.

## Combien de temps

Tant que l'entreprise utilise Mosaid, puis le temps demandé par la loi pour les documents comptables et de paie.

## Vos droits

Vous pouvez demander à voir, corriger ou supprimer vos données personnelles, dans les limites des obligations légales de votre employeur. Adressez-vous d'abord au propriétaire de l'entreprise.$fr$,
$ar$مشروع — سياسة الخصوصية$ar$,
$ar$> **مشروع — يجب أن يراجعه محامٍ.** هذا النص ليس نهائياً بعد.

## من المعني

كل شخص يستعمل موسايد في مقاولتكم: المالك والأجراء والأشخاص المدعوون.

## ما يحفظه موسايد عنكم

- اسمكم ورقم هاتفكم ودوركم في المقاولة.
- الأجهزة التي تستعملونها للدخول.
- ما تقومون به في موسايد (من أنشأ أو غيّر ماذا ومتى)، لكي تتمكن المقاولة من التحقق.
- إذا كنتم أجراء: معلومات الأجر التي يدخلها مشغلكم.

## لماذا

لتسجيل دخولكم بأمان، ولتشغيل وحدات المقاولة، وللاحتفاظ بأثر التغييرات المهمة.

## من يمكنه الاطلاع

فقط الأشخاص في مقاولتكم الذين لهم الصلاحية. معلومات الأجور محفوظة للأشخاص الذين تأذن لهم المقاولة.

## المدة

طوال استعمال المقاولة لموسايد، ثم المدة التي يفرضها القانون بالنسبة للوثائق المحاسبية ووثائق الأجور.

## حقوقكم

يمكنكم طلب الاطلاع على بياناتكم الشخصية أو تصحيحها أو حذفها، في حدود الالتزامات القانونية لمشغلكم. توجهوا أولاً إلى مالك المقاولة.$ar$);

SELECT app.admin_publish_terms('guidelines', 1, 'member', true,
$fr$PROJET — Règles d'utilisation pour le personnel$fr$,
$fr$> **Projet — à faire relire par un avocat.** Ce texte n'est pas encore définitif.

## Votre accès

- Votre code PIN est personnel. Ne le donnez à personne, même à un collègue.
- Utilisez Mosaid seulement pour votre travail dans l'entreprise.
- Sur un appareil partagé, déconnectez-vous quand vous avez fini.

## Les informations de l'entreprise

- Les clients, les prix, les salaires et les documents de l'entreprise sont confidentiels.
- Ne les copiez pas, ne les photographiez pas et ne les envoyez pas hors de l'entreprise sans accord.

## Ce que vous saisissez

- Saisissez ce qui s'est vraiment passé (quantités, heures, montants).
- Une erreur ? Corrigez-la dans Mosaid ou prévenez votre responsable. Les changements sont enregistrés avec votre nom.

## En cas de problème

Appareil perdu, code PIN vu par quelqu'un d'autre, ou quelque chose d'anormal : prévenez tout de suite le propriétaire de l'entreprise.$fr$,
$ar$مشروع — قواعد الاستعمال للمستخدمين$ar$,
$ar$> **مشروع — يجب أن يراجعه محامٍ.** هذا النص ليس نهائياً بعد.

## دخولكم

- رمزكم السري (PIN) شخصي. لا تعطوه لأحد، ولو كان زميلاً.
- استعملوا موسايد فقط لعملكم داخل المقاولة.
- على جهاز مشترك، اخرجوا من حسابكم عند الانتهاء.

## معلومات المقاولة

- الزبناء والأثمنة والأجور ووثائق المقاولة سرية.
- لا تنسخوها ولا تصوروها ولا ترسلوها خارج المقاولة بدون إذن.

## ما تدخلونه

- أدخلوا ما وقع فعلاً (الكميات، الساعات، المبالغ).
- خطأ؟ صححوه في موسايد أو أخبروا مسؤولكم. التغييرات تُسجل باسمكم.

## عند وقوع مشكل

جهاز ضائع، أو رمز سري رآه شخص آخر، أو أمر غير عادي: أخبروا مالك المقاولة فوراً.$ar$);

SELECT app.admin_publish_terms('ai_data', 1, 'owner', true,
$fr$PROJET — Envoi de données hors du Maroc pour la voix et l'IA$fr$,
$fr$> **Projet — à faire relire par un avocat.** Ce texte n'est pas encore définitif.

## De quoi s'agit-il

Certaines fonctions de Mosaid utilisent des services d'intelligence artificielle et de voix situés **hors du Maroc** :

- la lecture automatique des documents reçus (factures, bons) et des avis de marchés ;
- l'assistant Mosaid IA (écrit et parlé) ;
- la prononciation des noms par la voix de Mosaid ;
- les connecteurs IA (Claude, ChatGPT) si vous les autorisez.

## Ce qui part

Seulement ce qui est utile à la tâche demandée : le document à lire, la question posée et les informations de l'entreprise nécessaires pour y répondre, ou le nom à prononcer. Les fournisseurs ne reçoivent pas votre code PIN.

## Votre choix

- **Si vous acceptez**, ces fonctions peuvent être activées pour votre entreprise. Chacune garde son propre interrupteur dans Paramètres.
- **Si vous refusez**, la voix et l'IA restent coupées pour toute l'entreprise. Le reste de Mosaid fonctionne normalement. Vous pourrez accepter plus tard dans Paramètres › Documents acceptés.

## Qui décide

Seul le propriétaire de l'entreprise peut accepter, pour toute l'entreprise. Chaque personne garde aussi son propre accord pour sa voix.$fr$,
$ar$مشروع — إرسال بيانات خارج المغرب من أجل الصوت والذكاء الاصطناعي$ar$,
$ar$> **مشروع — يجب أن يراجعه محامٍ.** هذا النص ليس نهائياً بعد.

## ما المقصود

بعض وظائف موسايد تستعمل خدمات للذكاء الاصطناعي وللصوت توجد **خارج المغرب**:

- القراءة التلقائية للوثائق المستلمة (الفواتير، الوصولات) ولإعلانات الصفقات؛
- مساعد موسايد الذكي (كتابةً وصوتاً)؛
- نطق الأسماء بصوت موسايد؛
- موصلات الذكاء الاصطناعي (Claude، ChatGPT) إذا أذنتم بها.

## ما الذي يُرسل

فقط ما يلزم للمهمة المطلوبة: الوثيقة المراد قراءتها، أو السؤال المطروح ومعلومات المقاولة اللازمة للإجابة عنه، أو الاسم المراد نطقه. لا يتوصل المزودون برمزكم السري (PIN).

## اختياركم

- **إذا وافقتم**، يمكن تفعيل هذه الوظائف لمقاولتكم. تحتفظ كل وظيفة بزر تشغيلها الخاص في الإعدادات.
- **إذا رفضتم**، يبقى الصوت والذكاء الاصطناعي متوقفين لكل المقاولة. باقي موسايد يعمل بشكل عادي. يمكنكم الموافقة لاحقاً من الإعدادات › الوثائق المقبولة.

## من يقرر

وحده مالك المقاولة يمكنه الموافقة، باسم كل المقاولة. ويحتفظ كل شخص أيضاً بموافقته الخاصة على صوته.$ar$);
