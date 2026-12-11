import type { docs_v1 as DocsApis } from "googleapis/build/src/apis/docs/index.js";
import { OAuth2Client } from "googleapis-common";
import { docs as docsApi } from "googleapis/build/src/apis/docs/index.js";
//import { GoogleDocument } from "gatsby-source-google-docs/utils/google-document";

export class Doc {
	private readonly docsApi;
	private readonly documentId;

	public constructor({ accessToken, refreshToken, ...clientOptions }, documentId: string) {
		const client = new OAuth2Client(clientOptions);

		client.setCredentials({
			"access_token": accessToken,
			"refresh_token": refreshToken
		});

		this.docsApi = docsApi({
			"version": "v1",
			"auth": client
		});

		this.documentId = documentId;
	}

	public async get() {
		return (await this.docsApi.documents.get({
			"documentId": this.documentId
		}))["data"];
	}

	public append(request: DocsApis.Schema$InsertTextRequest) {
		return this.docsApi.documents.batchUpdate({
			"documentId": this.documentId,
			"requestBody": {
				"requests": [
					{
						"insertText": {
							"endOfSegmentLocation": {
								"segmentId": "" // An empty segment ID signifies the document's body.
							},
							...request
						}
					}
				]
			}
		});
	}

	public prepend(request: DocsApis.Schema$InsertTextRequest) {
		return this.docsApi.documents.batchUpdate({
			"documentId": this.documentId,
			"requestBody": {
				"requests": [
					{
						"insertText": {
							"location": {
								"index": 1
							},
							...request
						}
					}
				]
			}
		});
	}

	/* eslint-disable ts/class-methods-use-this, ts/no-empty-function -- What follows is placeholders for the Docs requests listed below, part of Doc's public shape but not yet built. */
	public async getAsMarkdown() {
		//return new GoogleDocument({ "document": await this.get() }).toMarkdown();
	}

	// InsertTextRequest (https://developers.google.com/docs/api/reference/rest/v1/documents/request#InsertTextRequest)
	// UpdateTextStyleRequest (https://developers.google.com/docs/api/reference/rest/v1/documents/request#UpdateTextStyleRequest)
	// CreateParagraphBulletsRequest (https://developers.google.com/docs/api/reference/rest/v1/documents/request#CreateParagraphBulletsRequest)
	// UpdateParagraphStyleRequest (https://developers.google.com/docs/api/reference/rest/v1/documents/request#UpdateParagraphStyleRequest)
	// InsertPageBreakRequest (https://developers.google.com/docs/api/reference/rest/v1/documents/request#InsertPageBreakRequest)

	public heading() {

	}

	public paragraph() {

	}

	public bold() {

	}

	public italic() {

	}

	public underline() {

	}

	public strikethrough() {

	}

	public highlight() {

	}

	public hyperlink() {

	}

	public preformatted() {

	}

	public code() {

	}

	public bulletedList() {

	}

	public numberedList() {

	}

	public pageBreak() {
		return { "insertPageBreak": {} };
	}

	public horizontalRule() {

	}
	/* eslint-enable ts/class-methods-use-this, ts/no-empty-function */
}
