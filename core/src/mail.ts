import { esc } from "./views.ts";
import { lang, tr } from "./lang/index.ts";

/**
 * Sending e-mail: sign-in codes and invitations.
 *
 * E-mail is optional on a self-hosted install. Without it, people sign in with a password, the owner gets a
 * first-access link in the server log, and invitations are links that an admin passes on.
 *
 * DADA_MAIL_TRANSPORT  "resend", "smtp", "log" or "none". Default: resend when RESEND_API_KEY is set,
 *                      smtp when SMTP_URL is set, else none. "log" prints e-mails in the server log (tests only).
 * DADA_MAIL_FROM       sender, e.g. "Dada Page <connexion@example.com>"
 * RESEND_API_KEY       hosted offer: Resend's API key
 * SMTP_URL             self-host: any SMTP server, e.g. smtp://user:pass@smtp.example.com:587
 */
export interface Mail {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export interface Mailer {
  readonly transport: string;
  send(mail: Mail): Promise<void>;
}

export function mailerFromEnv(env: NodeJS.ProcessEnv, publicUrl: string): Mailer | null {
  const from = env.DADA_MAIL_FROM?.trim() || `${env.DADA_PRODUCT_NAME?.trim() || "Dada Page"} <connexion@${new URL(publicUrl).hostname}>`;
  const transport = env.DADA_MAIL_TRANSPORT?.trim() || (env.RESEND_API_KEY ? "resend" : env.SMTP_URL ? "smtp" : "none");
  if (transport === "none") return null;
  if (transport === "resend") {
    const key = env.RESEND_API_KEY?.trim();
    if (!key) throw new Error("DADA_MAIL_TRANSPORT=resend needs RESEND_API_KEY");
    return new ResendMailer(key, from, env.RESEND_API_BASE?.trim() || "https://api.resend.com");
  }
  if (transport === "smtp") {
    const url = env.SMTP_URL?.trim();
    if (!url) throw new Error("DADA_MAIL_TRANSPORT=smtp needs SMTP_URL");
    return new SmtpMailer(url, from);
  }
  if (transport !== "log") throw new Error('DADA_MAIL_TRANSPORT must be "resend", "smtp", "log" or "none"');
  return new LogMailer();
}

class ResendMailer implements Mailer {
  readonly transport = "resend";
  constructor(
    private key: string,
    private from: string,
    private base: string,
  ) {}
  async send(mail: Mail): Promise<void> {
    const res = await fetch(`${this.base}/emails`, {
      method: "POST",
      headers: { authorization: `Bearer ${this.key}`, "content-type": "application/json" },
      body: JSON.stringify({ from: this.from, to: [mail.to], subject: mail.subject, text: mail.text, html: mail.html }),
    });
    if (!res.ok) throw new Error(`Resend refused the e-mail: ${res.status} ${(await res.text()).slice(0, 200)}`);
  }
}

class SmtpMailer implements Mailer {
  readonly transport = "smtp";
  private sender: Promise<{ sendMail(m: object): Promise<unknown> }>;
  constructor(url: string, private from: string) {
    this.sender = import("nodemailer").then((m) => m.default.createTransport(url));
  }
  async send(mail: Mail): Promise<void> {
    await (await this.sender).sendMail({ from: this.from, to: mail.to, subject: mail.subject, text: mail.text, html: mail.html });
  }
}

/** Prints e-mails in the server log. For a first trial without an e-mail service. */
export class LogMailer implements Mailer {
  readonly transport: string = "log";
  readonly sent: Mail[] = [];
  async send(mail: Mail): Promise<void> {
    this.sent.push(mail);
    if (this.sent.length > 50) this.sent.shift();
    console.log(`[mail] to=${mail.to} subject="${mail.subject}"\n${mail.text}\n[/mail]`);
  }
}

// ---------- the e-mails ----------

/** Where the logo image lives: the same site as the link in the e-mail. */
const logoFrom = (link: string) => {
  try {
    return `${new URL(link).origin}/id/assets/logo.png`;
  } catch {
    return "";
  }
};

const shell = (product: string, inner: string, link = "") => `<!doctype html><html lang="${lang()}"><body style="margin:0;background:#f7f7f5;padding:32px 16px;font-family:Inter,-apple-system,'Segoe UI',Helvetica,Arial,sans-serif;color:#1f1e1c">
<div style="max-width:420px;margin:0 auto;background:#fff;border-radius:10px;padding:28px;box-shadow:0 0 0 1px #ebeae6">
<div style="font-size:14px;font-weight:600;margin-bottom:20px">${logoFrom(link) ? `<img src="${esc(logoFrom(link))}" width="20" height="20" alt="" style="display:inline-block;vertical-align:-5px;border:0;margin-right:8px">` : ""}${esc(product)}</div>
${inner}
</div></body></html>`;

/** Says that openings are counted, with the page where to refuse. `said` is HTML. */
const seenLine = (said: string, about: string) => `<p style="margin:8px 0 0;color:#a6a5a1;font-size:12px">${said} <a href="${esc(about)}" style="color:#73726e">${tr("En savoir plus ou refuser")}</a></p>`;
const button = (href: string, label: string) =>
  `<a href="${esc(href)}" style="display:block;text-align:center;background:#1f1e1c;color:#fff;text-decoration:none;border-radius:6px;padding:12px 16px;font-weight:500;font-size:15px">${esc(label)}</a>`;

export function signInMail(product: string, to: string, code: string, link: string): Mail {
  const spaced = `${code.slice(0, 3)} ${code.slice(3)}`;
  return {
    to,
    subject: tr`Ton code ${product} : ${spaced}`,
    text: tr`Ton code de connexion : ${spaced}\n\nOu ouvre ce lien sur cet appareil :\n${link}\n\nIl marche 10 minutes. Tu n'as rien demandé ? Ignore cet e-mail, rien ne se passera.`,
    html: shell(
      product,
      tr`<div style="font-size:16px;font-weight:600">Ton code de connexion</div>
<div style="font:500 30px ui-monospace,Menlo,monospace;letter-spacing:.2em;background:#f7f7f5;border-radius:6px;padding:12px;text-align:center;margin:14px 0">${esc(spaced)}</div>
<p style="margin:0 0 14px;color:#73726e;font-size:14px">Ou clique ici, sur cet appareil :</p>
${button(link, tr`Se connecter à ${product}`)}
<p style="margin:18px 0 0;color:#a6a5a1;font-size:12px">Il marche 10 minutes. Tu n'as rien demandé ? Ignore cet e-mail, rien ne se passera.</p>`,
      link,
    ),
  };
}

/** An invitation to read one page, for someone without an account. */
/** `team` and `about`: who sees the openings, and the page that says it and lets them refuse (page-views.ts). */
export function shareInviteMail(product: string, to: string, m: { inviter: string; title: string; team: string; link: string; about: string; /** What the person wrote. */ message: string | null; /** The page asks for their address, and sends a code. */ code: boolean }): Mail {
  const said = m.message ? `${m.message}\n\n` : "";
  const how = m.code ? tr("Donne cette adresse e-mail sur la page : tu reçois un code pour l'ouvrir. Pas besoin de compte.") : tr("Pas besoin de compte.");
  // Without a code, nobody knows who opened it.
  const seen = m.code ? tr`${m.team} verra quand tu ouvres cette page.` : tr`${m.team} compte les ouvertures, sans ton nom.`;
  return {
    to,
    subject: tr`${m.inviter} partage « ${m.title} » avec toi`,
    text: tr`${m.inviter} partage « ${m.title} » avec toi.\n\n${said}Ouvre la page :\n${m.link}\n\n${how}\n\n${seen} En savoir plus ou refuser : ${m.about}`,
    html: shell(
      product,
      tr`<div style="font-size:16px;font-weight:600;margin-bottom:18px">${esc(m.inviter)} partage « ${esc(m.title)} » avec toi</div>
${m.message ? `<p style="margin:0 0 18px;font-size:15px;line-height:1.5;white-space:pre-line">${esc(m.message)}</p>` : ""}${button(m.link, tr("Ouvrir la page"))}
<p style="margin:18px 0 0;color:#a6a5a1;font-size:12px">${how}</p>
${seenLine(esc(seen), m.about)}`,
      m.link,
    ),
  };
}

/** The code that opens a shared page, for someone without an account. */
export function shareCodeMail(product: string, to: string, code: string, title: string, link: string): Mail {
  const spaced = `${code.slice(0, 4)} ${code.slice(4)}`;
  return {
    to,
    subject: tr`Ton code pour ouvrir « ${title} » : ${spaced}`,
    text: tr`Ton code pour ouvrir « ${title} » : ${spaced}\n\nTape-le sur la page où tu as donné ton adresse. Il marche 10 minutes.\n\nTu n'as rien demandé ? Ignore cet e-mail.`,
    html: shell(
      product,
      tr`<div style="font-size:16px;font-weight:600">Ton code pour ouvrir « ${esc(title)} »</div>
<div style="font:500 30px ui-monospace,Menlo,monospace;letter-spacing:.2em;background:#f7f7f5;border-radius:6px;padding:12px;text-align:center;margin:14px 0">${esc(spaced)}</div>
<p style="margin:0;color:#a6a5a1;font-size:12px">Tape-le sur la page où tu as donné ton adresse. Il marche 10 minutes. Tu n'as rien demandé ? Ignore cet e-mail.</p>`,
      link,
    ),
  };
}

/** An invitation into one project, with the role there. */
export function projectInviteMail(product: string, to: string, inviter: string, project: string, team: string, role: string, link: string, about: string): Mail {
  return {
    to,
    subject: tr`${inviter} t'invite dans le projet ${project}`,
    text: tr`${inviter} t'invite dans le projet ${project} (${team}) sur ${product}, comme ${role}.\n\nOuvre le projet :\n${link}\n\nLe lien marche 14 jours.\n\n${team} verra quand tu ouvres ses pages. En savoir plus ou refuser : ${about}`,
    html: shell(
      product,
      tr`<div style="font-size:16px;font-weight:600;margin-bottom:6px">${esc(inviter)} t'invite dans le projet ${esc(project)}</div>
<p style="margin:0 0 18px;color:#73726e;font-size:14px">Espace ${esc(team)} · ton rôle : ${esc(role)}.</p>
${button(link, tr("Ouvrir le projet"))}
<p style="margin:18px 0 0;color:#a6a5a1;font-size:12px">Le lien marche 14 jours.</p>
${seenLine(tr`${esc(team)} verra quand tu ouvres ses pages.`, about)}`,
      link,
    ),
  };
}

/** The reminder before the first payment, sent about 3 days before a trial ends. */
export function trialEndingMail(product: string, to: string, team: string, endsOn: string, link: string): Mail {
  return {
    to,
    subject: tr`Votre essai ${product} se termine le ${endsOn}`,
    text: tr`Votre essai de ${product} pour ${team} se termine le ${endsOn}. Le premier paiement aura lieu ce jour-là.\n\nPour changer de formule ou annuler, en un clic :\n${link}\n\nSi tout vous convient, vous n'avez rien à faire.`,
    html: shell(
      product,
      tr`<div style="font-size:16px;font-weight:600;margin-bottom:6px">Votre essai se termine le ${esc(endsOn)}</div>
<p style="margin:0 0 18px;color:#73726e;font-size:14px">Le premier paiement pour ${esc(team)} aura lieu ce jour-là. Si tout vous convient, vous n'avez rien à faire.</p>
${button(link, tr("Changer de formule ou annuler"))}`,
      link,
    ),
  };
}

export function inviteMail(product: string, to: string, inviter: string, team: string, link: string): Mail {
  return {
    to,
    subject: tr`${inviter} t'invite dans l'espace ${team}`,
    text: tr`${inviter} t'invite dans l'espace ${team} sur ${product}.\n\nRejoins l'équipe :\n${link}\n\nLe lien marche 14 jours.`,
    html: shell(
      product,
      tr`<div style="font-size:16px;font-weight:600;margin-bottom:6px">${esc(inviter)} t'invite dans l'espace ${esc(team)}</div>
<p style="margin:0 0 18px;color:#73726e;font-size:14px">Les pages que l'équipe fait avec Claude ou ChatGPT, au même endroit.</p>
${button(link, tr("Rejoindre l'équipe"))}
<p style="margin:18px 0 0;color:#a6a5a1;font-size:12px">Le lien marche 14 jours.</p>`,
      link,
    ),
  };
}

export function mentionMail(product: string, to: string, author: string, pageTitle: string, excerpt: string, link: string): Mail {
  const where = pageTitle ? tr` dans « ${pageTitle} »` : "";
  return {
    to,
    subject: tr`${author} t'a mentionné${where}`,
    text: tr`${author} t'a mentionné${where} :\n\n« ${excerpt} »\n\nVoir le commentaire :\n${link}`,
    html: shell(
      product,
      tr`<div style="font-size:16px;font-weight:600;margin-bottom:10px">${esc(author)} t'a mentionné${esc(where)}</div>
<div style="border-left:3px solid #d9634c;padding:4px 0 4px 12px;margin:0 0 18px;color:#1f1e1c;font-size:14px;white-space:pre-wrap">${esc(excerpt)}</div>
${button(link, tr("Voir le commentaire"))}`,
      link,
    ),
  };
}
